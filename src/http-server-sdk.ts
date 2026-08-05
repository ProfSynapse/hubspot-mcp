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
import { ContextRegistry, DealPipelineContextProvider, CustomObjectSchemaContextProvider } from './core/context/index.js';

// Import extracted modules (FIX 10)
import { EnhancedEventStore } from './core/event-store-sdk.js';
import { SessionManager } from './core/session-manager-sdk.js';

// Import existing configuration and utilities
import { loadConfig, validateConfiguration, isDevelopment } from './config/environment.js';
import { createLogger, createLogSampler } from './utils/logger.js';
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

// Token-bucket log sampler for burst-prone reject/error paths. Under a reconnect
// storm (H1) every rejected attempt would otherwise log one line and trip
// Railway's 500 logs/sec cap; the sampler bounds output per key per second.
// (See docs/architecture/mcp-log-flood-fix-design.md §4.5.)
const sampledLog = createLogSampler(logger);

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
  // Optional — portals with no custom objects initialize this to an empty set
  // rather than failing startup.
  contextRegistry.register(new CustomObjectSchemaContextProvider());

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

// Global session manager instance.
// Stale-session cleanup runs on the SessionManager-owned interval
// (session-manager-sdk.ts), which is cleared in shutdown(). The previous
// duplicate interval here was an orphan (never cleared) and is removed
// (Change 4 / H3 — see mcp-log-flood-fix-design.md §7).
const sessionManager = new SessionManager();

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
    void sessionManager.closeSession(sessionId).catch((error) => logger.error({ err: error, sessionId }, 'closeSession (proxy delete) failed'));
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

  logger.debug({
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
        sampledLog('session-not-active', 'warn', { sessionId, status: session.status }, 'Session not active, cleaning up');
        void sessionManager.closeSession(sessionId).catch((error) => logger.error({ err: error, sessionId }, 'closeSession (stale-on-post) failed'));
      } else {
        sampledLog('session-not-found', 'warn', { sessionId }, 'Session not found, client may need to reinitialize');
      }

      // Unknown/expired session record. Return 404 / -32001 'Session not found'
      // to match the SDK's own validateSession mismatch path, so the client sees
      // ONE consistent re-initialize signal regardless of which path catches the
      // dead session (Change 3 / H1 — see mcp-log-flood-fix-design.md §6.3).
      // The status code is the load-bearing signal; error.data is belt-and-suspenders.
      res.status(404).json({
        jsonrpc: '2.0',
        error: {
          code: -32001,
          message: 'Session not found',
          data: { reason: 'session_not_found', action: 'reinitialize' },
        },
        id: null,
      });
      return;
    }

    // FIX 2: Check initialization BEFORE allocating any resources.
    // If not an initialize request and no session exists, reject immediately.
    if (!isInitializeRequest(req.body)) {
      sampledLog('invalid-mcp-request', 'error', { method: req.body?.method }, 'Invalid MCP request - missing session or not initialization');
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
      sampledLog('session-capacity', 'warn', { currentSessions: sessionManager.getSessionCount(), max: MAX_SESSIONS }, 'Session capacity reached, rejecting new connection');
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

    logger.debug('Creating new session for initialization request');

    const eventStore = new EnhancedEventStore();
    let newSessionId: string | null = null;

    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      eventStore,
      onsessioninitialized: (sessionId) => {
        newSessionId = sessionId;
        logger.debug({ sessionId }, 'Transport session initialized');
      }
    });

    // Enhanced transport error handling
    transport.onclose = () => {
      if (newSessionId) {
        logger.debug({ sessionId: newSessionId }, 'Transport closed, cleaning up session');
        void sessionManager.closeSession(newSessionId).catch((error) => logger.error({ err: error, sessionId: newSessionId }, 'closeSession (transport onclose) failed'));
      }
    };

    // Add error handler for transport
    transport.onerror = (error) => {
      sampledLog('transport-error', 'error', { err: error, sessionId: newSessionId }, 'Transport error occurred');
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
      logger.debug('MCP server connected to new transport');
    } catch (connectError) {
      logger.error({ err: connectError }, 'Failed to connect MCP server to transport');
      throw connectError;
    }

    // Handle the initialization request
    await transport.handleRequest(req, res, req.body);

    // Create session record after successful initialization
    if (newSessionId) {
      sessionManager.createSession(newSessionId, transport, mcpServer, eventStore);
      sessionManager.updateSessionStatus(newSessionId, 'active');
      logger.debug({ sessionId: newSessionId }, 'Session created and activated successfully');
    } else {
      logger.error('Session ID not generated during initialization');
    }

    return;

  } catch (error) {
    logger.error({ err: error, sessionId }, 'Error handling MCP request');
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
  logger.debug({ sessionId, lastEventId }, 'SSE connection request');

  try {
    // Set up connection monitoring
    const onClose = () => {
      logger.debug({ sessionId }, 'SSE connection closed');
    };

    const onError = (error: Error) => {
      logger.error({ err: error, sessionId }, 'SSE connection error');
      sessionManager.updateSessionStatus(sessionId, 'closing');
    };

    res.on('close', onClose);
    res.on('error', onError);

    await session.transport.handleRequest(req, res);
    logger.debug({ sessionId }, 'SSE stream established');
  } catch (error) {
    logger.error({ err: error, sessionId }, 'Error handling SSE request');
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

  logger.debug({ sessionId }, 'Session termination request');
  sessionManager.updateSessionStatus(sessionId, 'closing');

  try {
    await session.transport.handleRequest(req, res);
    logger.debug({ sessionId }, 'Session termination handled by transport');

    // Clean up the session
    void sessionManager.closeSession(sessionId).catch((error) => logger.error({ err: error, sessionId }, 'closeSession (session termination) failed'));

  } catch (error) {
    logger.error({ err: error, sessionId }, 'Error handling session termination');

    // Ensure session cleanup even on error
    void sessionManager.closeSession(sessionId).catch((cleanupError) => logger.error({ err: cleanupError, sessionId }, 'closeSession (session termination error path) failed'));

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
  logger.error({ err: dbError }, 'Failed to initialize database on startup');
}

// Crash-hardening state (Change 2 / H2 — see mcp-log-flood-fix-design.md §5).
// Once the HTTP server is listening, a recoverable per-session/per-connection
// error must NOT kill the whole process (that converts a transient client
// problem into downtime and, with Railway's ON_FAILURE/max-10 restart policy,
// manufactures a restart loop). Errors before listen, or classified fatal,
// still exit loudly.
let serverListening = false;

// Recoverable-crash-rate circuit breaker: if recoverable uncaught errors come
// faster than UNCAUGHT_FATAL_THRESHOLD within UNCAUGHT_WINDOW_MS, treat the
// situation as systemic and exit (let Railway restart) — so we absorb the
// occasional transient error but still escape a tight error loop.
const UNCAUGHT_FATAL_THRESHOLD = 25;
const UNCAUGHT_WINDOW_MS = 60 * 1000;
let recoverableCrashWindowStart = Date.now();
let recoverableCrashCount = 0;

/**
 * Classify an uncaught error as fatal (the process is genuinely unrecoverable
 * and must exit) vs. recoverable (a per-connection/per-session failure that
 * does not corrupt global process state, so the process can keep serving other
 * sessions). See mcp-log-flood-fix-design.md §5.3.
 *
 * @param err - the value thrown / rejection reason (may not be an Error)
 * @returns true if the process should exit, false if it can continue
 */
function isFatalError(err: unknown): boolean {
  // Errors before the HTTP server is listening are startup failures — fail loudly.
  if (!serverListening) {
    return true;
  }

  // Non-Error throws can't be inspected for a code; treat as recoverable
  // post-listen (they are logged and counted by the circuit breaker).
  if (!(err instanceof Error)) {
    return false;
  }

  const code = (err as NodeJS.ErrnoException).code;

  // Listen / socket-level failures: the HTTP server can no longer serve.
  const FATAL_CODES = new Set(['EADDRINUSE', 'EACCES', 'EADDRNOTAVAIL']);
  if (code && FATAL_CODES.has(code)) {
    return true;
  }

  // Out-of-memory / heap exhaustion — the process is unrecoverable.
  // BEST-EFFORT ONLY: true V8 heap exhaustion usually aborts the process
  // directly without a catchable error, so this branch fires mainly for the
  // softer explicit-RangeError cases. The circuit breaker below is the real
  // backstop for a memory-leak-driven error storm.
  if (err instanceof RangeError && /heap|out of memory/i.test(err.message)) {
    return true;
  }
  if (/heap out of memory|allocation failed/i.test(err.message)) {
    return true;
  }

  // Everything else once listening is a per-session/per-connection failure:
  // recoverable. Safe to continue precisely because sessions are isolated
  // (per-session McpServer + transport, commit 17283b1 / C1) — one bad session
  // cannot poison the others.
  return false;
}

/**
 * Handle an uncaught error (exception or unhandled rejection). Fatal or
 * pre-listen errors log at `fatal` and trigger graceful shutdown; recoverable
 * post-listen errors log (sampled) and let the process continue, unless the
 * recoverable-crash rate exceeds the circuit-breaker threshold.
 *
 * @param err - the value thrown / rejection reason
 * @param source - which handler fired ('uncaughtException' | 'unhandledRejection')
 */
function handleUncaught(err: unknown, source: string): void {
  // Wrap the whole body: a throw inside the sampler or breaker bookkeeping
  // would otherwise become a NEW uncaughtException and re-enter this handler
  // (recursion). Last-resort: console.error (logger may itself be implicated)
  // + hard exit so Railway restarts a clean replica.
  try {
    if (isFatalError(err)) {
      logger.fatal({ err, source }, 'Fatal uncaught error — shutting down');
      shutdown(source);
      return;
    }

    // Recoverable: log (sampled, so an error loop can't flood) and continue.
    sampledLog('uncaught-recoverable', 'error', { err, source }, 'Recoverable uncaught error — continuing');

    // Circuit breaker: count recoverable errors in a rolling window.
    const now = Date.now();
    if (now - recoverableCrashWindowStart >= UNCAUGHT_WINDOW_MS) {
      recoverableCrashWindowStart = now;
      recoverableCrashCount = 0;
    }
    recoverableCrashCount++;

    if (recoverableCrashCount > UNCAUGHT_FATAL_THRESHOLD) {
      // Terminal fatal: log directly (NOT via the sampler — a restart cause
      // must never be suppressed) so the reason is visible in Railway.
      logger.fatal(
        { count: recoverableCrashCount, windowMs: UNCAUGHT_WINDOW_MS, source },
        'Recoverable crash rate exceeded threshold — shutting down (systemic failure)'
      );
      shutdown('recoverable-crash-rate');
    }
  } catch (handlerError) {
    // The handler itself failed — do not risk re-entrancy. Bail hard.
    // eslint-disable-next-line no-console
    console.error('handleUncaught failed; forcing exit', { handlerError, source });
    process.exit(1);
  }
}

// Start server
const server = app.listen(PORT, () => {
  serverListening = true;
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
    logger.error({ err: error }, 'Error during session cleanup');
  }

  // Close HTTP server
  server.close((err) => {
    if (err) {
      logger.error({ err }, 'Error closing HTTP server');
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

// Handle uncaught exceptions / unhandled rejections (Change 2 / H2).
// Recoverable post-listen errors are logged (sampled) and the process keeps
// serving; fatal or pre-listen errors trigger graceful shutdown. SIGTERM/SIGINT
// graceful shutdown above is unchanged (C2).
process.on('uncaughtException', (error) => {
  handleUncaught(error, 'uncaughtException');
});

process.on('unhandledRejection', (reason) => {
  handleUncaught(reason, 'unhandledRejection');
});

export default app;
