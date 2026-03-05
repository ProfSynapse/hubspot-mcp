/**
 * Location: /src/http-server-sdk.ts
 *
 * MCP HTTP Server using Official SDK with Meta-Tools Architecture.
 *
 * Exposes two tools to LLMs:
 * - hubspot_getTools: Discover available operations and their schemas
 * - hubspot_useTools: Execute any operation with server-side validation
 *
 * Used by:
 * - Railway deployment: Entry point for the production server
 * - Development: Local server for testing and development
 *
 * How it works:
 * - MetaToolsRegistrationFactory registers the two meta-tools
 * - BcpToolDelegator maps domain/operation to actual BCP tool handlers
 * - SchemaRegistry provides runtime schema discovery from BCP tools
 * - Context providers enrich schemas with dynamic data (deal stages, etc.)
 */

import express, { Request, Response } from 'express';
import { randomUUID } from 'node:crypto';
import cors from 'cors';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js';

// Import core architecture
import { BcpToolDelegator } from './core/bcp-tool-delegator.js';
import { MetaToolsRegistrationFactory } from './core/meta-tools-factory.js';
import { ContextRegistry, DealPipelineContextProvider } from './core/context/index.js';

// Import extracted modules (FIX 10)
import { EnhancedEventStore } from './core/event-store-sdk.js';
import { SessionManager } from './core/session-manager-sdk.js';

// Import existing configuration and utilities
import { loadConfig, validateConfiguration, isDevelopment } from './config/environment.js';
import { createLogger } from './utils/logger.js';
import { initializeDatabaseOnStartup } from './core/database-startup.js';

// Import security middleware
import { createRateLimit, createSecurityHeaders, requestSizeLimit, validateMCPRequest } from './middleware/security.js';

// Maximum concurrent sessions before rejecting new connections
const MAX_SESSIONS = 100;

// Load configuration
const config = loadConfig();
validateConfiguration(config);

const logger = createLogger({
  level: config.LOG_LEVEL || 'info',
  environment: config.NODE_ENV || 'development',
  serviceName: 'hubspot-mcp-sdk',
  version: '0.1.0'
});

const PORT = config.PORT || 3000;

// Create Express app
const app = express();
app.use(express.json());

// Security middleware
app.use(createSecurityHeaders());
app.use(createRateLimit({ windowMs: 15 * 60 * 1000, max: 1000, skipFailedRequests: true }));
app.use(requestSizeLimit(10 * 1024 * 1024));

// CORS configuration (no credentials — MCP doesn't use cookies; wildcard + credentials is a spec violation)
app.use(cors({
  origin: '*',
  exposedHeaders: ["Mcp-Session-Id"]
}));

// Global singletons — delegator and contextRegistry are expensive to initialize
// (HubSpot API calls, BCP cache). McpServer is created per-session (cheap).
let globalMCPServer: McpServer | null = null; // kept for health check compatibility
let globalDelegator: BcpToolDelegator | null = null;
let globalContextRegistry: ContextRegistry | null = null;

/**
 * Initialize global singletons (delegator + contextRegistry).
 * These are expensive (HubSpot API calls) and shared across all sessions.
 */
async function initializeGlobalSingletons(): Promise<{ delegator: BcpToolDelegator; contextRegistry: ContextRegistry }> {
  // Return existing singletons if already created
  if (globalDelegator && globalContextRegistry) {
    logger.debug('♻️ Reusing existing global singletons');
    return { delegator: globalDelegator, contextRegistry: globalContextRegistry };
  }

  logger.info('🚀 Initializing global singletons (delegator + context)...');

  // Validate HubSpot API token
  const apiKey = process.env.HUBSPOT_ACCESS_TOKEN;
  if (!apiKey) {
    throw new Error('HUBSPOT_ACCESS_TOKEN environment variable is required');
  }

  // Create and initialize context registry
  logger.info('🔧 Initializing context providers...');
  const contextRegistry = new ContextRegistry();

  // Register context providers
  contextRegistry.register(new DealPipelineContextProvider());

  // Initialize all context providers (this will fetch pipeline data)
  try {
    await contextRegistry.initializeAll(apiKey);
    const stats = contextRegistry.getStats();
    logger.info(`✅ Context providers initialized: ${stats.initializedProviders}/${stats.totalProviders}`);
  } catch (error) {
    logger.error('❌ Failed to initialize context providers:', error);
    throw error;
  }

  // Create delegation architecture components
  const delegator = new BcpToolDelegator();

  // Log cache statistics
  const cacheStats = delegator.getCacheStats();
  logger.info(`📊 Cache initialized: ${cacheStats.bcpCount} BCPs, ${cacheStats.toolCount} tools`);

  // Store global references
  globalDelegator = delegator;
  globalContextRegistry = contextRegistry;

  return { delegator, contextRegistry };
}

/**
 * Create a fresh McpServer instance for a new session.
 * McpServer + tool registration is cheap — safe to do per session.
 * This prevents the SDK from replacing _transport on connect(),
 * which caused old sessions to lose their response path and hang.
 */
async function createSessionMCPServer(delegator: BcpToolDelegator, contextRegistry: ContextRegistry): Promise<McpServer> {
  const server = new McpServer({
    name: 'hubspot-mcp',
    version: '0.1.0',
  }, {
    capabilities: {
      tools: {},
      logging: {}
    }
  });

  // Register meta-tools (hubspot_getTools + hubspot_useTools) on this session's server
  try {
    const toolFactory = new MetaToolsRegistrationFactory(contextRegistry);
    await toolFactory.registerAllTools(server, delegator);
    logger.debug('✅ Meta-tools registered on session McpServer');
  } catch (error) {
    logger.error('❌ Failed to register tools on session McpServer:', error);
    throw error;
  }

  // Track for health check (shows last created server)
  globalMCPServer = server;

  return server;
}

// Global session manager instance
const sessionManager = new SessionManager();

// FIX 4: Periodic stale-session cleanup on a separate interval
setInterval(() => sessionManager.cleanupStaleSessions(), 60 * 1000);

// Legacy compatibility - map interface
const transports: { [sessionId: string]: StreamableHTTPServerTransport } = new Proxy({}, {
  get(target, sessionId: string) {
    const session = sessionManager.getSession(sessionId);
    return session?.transport;
  },
  has(target, sessionId: string) {
    return sessionManager.getSession(sessionId) !== undefined;
  },
  set() {
    throw new Error('Use sessionManager.createSession() instead');
  },
  deleteProperty(target, sessionId: string) {
    sessionManager.closeSession(sessionId);
    return true;
  }
});

/**
 * Handle MCP POST requests (client-to-server communication)
 *
 * FIX 2: The isInitializeRequest check happens BEFORE any resource allocation
 * (transport, eventStore, mcpServer). Non-init requests without a session
 * are rejected immediately with no resources allocated.
 */
const handleMCPPost = async (req: Request, res: Response) => {
  const sessionId = req.headers['mcp-session-id'] as string | undefined;

  logger.info({
    sessionId,
    method: req.body?.method,
    hasSessionId: !!sessionId,
    isInitialize: !sessionId && isInitializeRequest(req.body)
  }, 'MCP POST request received');

  try {
    // Handle existing session
    if (sessionId) {
      const session = sessionManager.getSession(sessionId);
      if (session && session.status === 'active') {
        logger.debug({ sessionId }, 'Using existing session');
        await session.transport.handleRequest(req, res, req.body);
        logger.debug({ sessionId }, 'Request handled with existing session');
        return;
      } else if (session && session.status !== 'active') {
        logger.warn({ sessionId, status: session.status }, 'Session not active, cleaning up');
        sessionManager.closeSession(sessionId);
      } else {
        logger.warn({ sessionId }, 'Session not found, client may need to reinitialize');
      }

      // Invalid session - return error
      res.status(400).json({
        jsonrpc: '2.0',
        error: {
          code: -32000,
          message: 'Invalid or expired session ID',
        },
        id: null,
      });
      return;
    }

    // FIX 2: Check initialization BEFORE allocating any resources.
    // If not an initialize request and no session exists, reject immediately.
    if (!isInitializeRequest(req.body)) {
      logger.error({ body: req.body }, 'Invalid MCP request - missing session or not initialization');
      res.status(400).json({
        jsonrpc: '2.0',
        error: {
          code: -32000,
          message: 'Bad Request: No valid session ID provided and not an initialization request',
        },
        id: null,
      });
      return;
    }

    // --- From here on we know this is an initialize request ---

    // Reject if at session capacity
    if (sessionManager.getSessionCount() >= MAX_SESSIONS) {
      logger.warn({ currentSessions: sessionManager.getSessionCount(), max: MAX_SESSIONS }, 'Session capacity reached, rejecting new connection');
      res.status(503).json({
        jsonrpc: '2.0',
        error: {
          code: -32000,
          message: 'Server at session capacity. Try again later.',
        },
        id: null,
      });
      return;
    }

    logger.info('Creating new session for initialization request');

    const eventStore = new EnhancedEventStore();
    let newSessionId: string | null = null;

    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      eventStore,
      onsessioninitialized: (sessionId) => {
        newSessionId = sessionId;
        logger.info({ sessionId }, 'Transport session initialized');
      }
    });

    // Enhanced transport error handling
    transport.onclose = () => {
      if (newSessionId) {
        logger.info({ sessionId: newSessionId }, 'Transport closed, cleaning up session');
        sessionManager.closeSession(newSessionId);
      }
    };

    // Add error handler for transport
    transport.onerror = (error) => {
      logger.error({ error, sessionId: newSessionId }, 'Transport error occurred');
      if (newSessionId) {
        sessionManager.updateSessionStatus(newSessionId, 'closing');
      }
    };

    // Initialize global singletons (delegator + context) if not already done
    const { delegator, contextRegistry } = await initializeGlobalSingletons();

    // Create a fresh McpServer for this session — prevents transport replacement bug
    // where SDK replaces _transport on connect(), causing old sessions to hang
    const mcpServer = await createSessionMCPServer(delegator, contextRegistry);

    try {
      await mcpServer.connect(transport);
      logger.info('MCP server connected to new transport');
    } catch (connectError) {
      logger.error({ error: connectError }, 'Failed to connect MCP server to transport');
      throw connectError;
    }

    // Handle the initialization request
    await transport.handleRequest(req, res, req.body);

    // Create session record after successful initialization
    if (newSessionId) {
      sessionManager.createSession(newSessionId, transport, mcpServer, eventStore);
      sessionManager.updateSessionStatus(newSessionId, 'active');
      logger.info({ sessionId: newSessionId }, 'Session created and activated successfully');
    } else {
      logger.error('Session ID not generated during initialization');
    }

    return;

  } catch (error) {
    logger.error({ error, sessionId }, 'Error handling MCP request');
    if (!res.headersSent) {
      res.status(500).json({
        jsonrpc: '2.0',
        error: {
          code: -32603,
          message: 'Internal server error',
        },
        id: null,
      });
    }
  }
};

/**
 * Handle MCP GET requests (Server-Sent Events for notifications)
 */
const handleMCPGet = async (req: Request, res: Response) => {
  const sessionId = req.headers['mcp-session-id'] as string | undefined;

  if (!sessionId) {
    logger.error('Missing session ID for SSE request');
    res.status(400).send('Missing session ID');
    return;
  }

  const session = sessionManager.getSession(sessionId);
  if (!session) {
    logger.error({ sessionId }, 'Invalid session ID for SSE request');
    res.status(400).send('Invalid or expired session ID');
    return;
  }

  if (session.status !== 'active') {
    logger.error({ sessionId, status: session.status }, 'Session not active for SSE request');
    res.status(400).send('Session not active');
    return;
  }

  const lastEventId = req.headers['last-event-id'] as string | undefined;
  logger.info({ sessionId, lastEventId }, 'SSE connection request');

  try {
    // Set up connection monitoring
    const onClose = () => {
      logger.info({ sessionId }, 'SSE connection closed');
    };

    const onError = (error: Error) => {
      logger.error({ error, sessionId }, 'SSE connection error');
      sessionManager.updateSessionStatus(sessionId, 'closing');
    };

    res.on('close', onClose);
    res.on('error', onError);

    await session.transport.handleRequest(req, res);
    logger.info({ sessionId }, 'SSE stream established');
  } catch (error) {
    logger.error({ error, sessionId }, 'Error handling SSE request');
    sessionManager.updateSessionStatus(sessionId, 'closing');
    if (!res.headersSent) {
      res.status(500).send('Internal server error');
    }
  }
};

/**
 * Handle MCP DELETE requests (session termination)
 */
const handleMCPDelete = async (req: Request, res: Response) => {
  const sessionId = req.headers['mcp-session-id'] as string | undefined;

  if (!sessionId) {
    logger.error('Missing session ID for termination request');
    res.status(400).send('Missing session ID');
    return;
  }

  const session = sessionManager.getSession(sessionId);
  if (!session) {
    logger.warn({ sessionId }, 'Session not found for termination request, may already be terminated');
    res.status(200).send('Session not found or already terminated');
    return;
  }

  logger.info({ sessionId }, 'Session termination request');
  sessionManager.updateSessionStatus(sessionId, 'closing');

  try {
    await session.transport.handleRequest(req, res);
    logger.info({ sessionId }, 'Session termination handled by transport');

    // Clean up the session
    sessionManager.closeSession(sessionId);

  } catch (error) {
    logger.error({ error, sessionId }, 'Error handling session termination');

    // Ensure session cleanup even on error
    sessionManager.closeSession(sessionId);

    if (!res.headersSent) {
      res.status(500).send('Error processing session termination');
    }
  }
};

// Register MCP endpoints
app.post('/mcp', validateMCPRequest, handleMCPPost);
app.get('/mcp', handleMCPGet);
app.delete('/mcp', handleMCPDelete);

// Health check endpoint with enhanced session information
app.get('/health', (req, res) => {
  const sessionStats = sessionManager.getStats();
  const hasGlobalServer = globalMCPServer !== null;
  const delegatorStats = globalDelegator ? globalDelegator.getCacheStats() : { bcpCount: 0, toolCount: 0 };

  res.json({
    status: 'healthy',
    service: 'hubspot-mcp-sdk',
    version: '0.1.0',
    timestamp: new Date().toISOString(),
    sessions: {
      active: sessionStats.active,
      total: sessionStats.total,
      averageAgeMs: Math.round(sessionStats.avgAge)
    },
    server: {
      hasGlobalInstance: hasGlobalServer,
      bcpCount: delegatorStats.bcpCount,
      toolCount: delegatorStats.toolCount
    },
    tools: ['hubspot_getTools', 'hubspot_useTools'],
    architecture: 'meta-tools'
  });
});

// Debug endpoint for session details (only in development)
if (isDevelopment(config)) {
  app.get('/debug/sessions', (req, res) => {
    const sessionStats = sessionManager.getStats();
    const eventStoreStats = globalDelegator ? globalDelegator.getCacheStats() : null;

    res.json({
      sessionManager: sessionStats,
      eventStore: eventStoreStats,
      hasGlobalServer: globalMCPServer !== null,
      timestamp: new Date().toISOString()
    });
  });
}

// FIX 7: Initialize database before starting server — log failures explicitly
try {
  await initializeDatabaseOnStartup();
} catch (dbError) {
  logger.error({ error: dbError }, 'Failed to initialize database on startup');
}

// Start server
const server = app.listen(PORT, () => {
  logger.info({ port: PORT }, '🚀 HubSpot MCP Server (SDK + Delegated BCP) listening');
  logger.info('🔧 Test with: /health endpoint');
  logger.info('📡 MCP endpoint: /mcp');
  logger.info(`🌐 Connect Claude Desktop to: ${isDevelopment(config) ? 'http://localhost:' + PORT : 'https://hubspot.synapticlabs.ai'}/mcp`);
  logger.info('🏗️ Architecture: Official MCP SDK + Delegated BCP Tools');
});

// FIX 13: SIGTERM handler for container / Railway graceful shutdown
process.on('SIGTERM', async () => {
  logger.info('SIGTERM received — starting graceful shutdown');
  server.close(() => {
    logger.info('HTTP server closed');
    process.exit(0);
  });
  setTimeout(() => {
    logger.warn('Graceful shutdown timeout — forcing exit');
    process.exit(1);
  }, 10000);
});

// Enhanced graceful shutdown
const shutdown = async (signal: string) => {
  logger.info({ signal }, '🛑 Shutting down server...');

  try {
    // Shutdown session manager (closes all sessions)
    sessionManager.shutdown();

    // Clear global references
    globalMCPServer = null;
    globalDelegator = null;
    globalContextRegistry = null;

    logger.info('✅ Session cleanup complete');
  } catch (error) {
    logger.error({ error }, 'Error during session cleanup');
  }

  // Close HTTP server
  server.close((err) => {
    if (err) {
      logger.error({ error: err }, 'Error closing HTTP server');
      process.exit(1);
    } else {
      logger.info('✅ Server shutdown complete');
      process.exit(0);
    }
  });

  // Force shutdown after timeout
  setTimeout(() => {
    logger.warn('Force shutdown after timeout');
    process.exit(1);
  }, 10000);
};

// Handle shutdown signals
process.on('SIGINT', () => shutdown('SIGINT'));

// Handle uncaught exceptions
process.on('uncaughtException', (error) => {
  logger.fatal({ error }, 'Uncaught exception');
  shutdown('uncaughtException');
});

process.on('unhandledRejection', (reason, promise) => {
  logger.fatal({ reason, promise }, 'Unhandled rejection');
  shutdown('unhandledRejection');
});

export default app;
