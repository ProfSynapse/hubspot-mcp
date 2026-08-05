/**
 * HTTP Server SDK Tests
 * Location: tests/http-server-sdk.test.ts
 *
 * Tests for src/http-server-sdk.ts — the MCP HTTP server using the official SDK.
 * Covers SessionManager lifecycle, EnhancedEventStore, heartbeat zombie-session fix,
 * per-session McpServer isolation, and HTTP endpoint behavior.
 *
 * Strategy: The module has heavy side effects and unexported internal classes.
 * We mock the MCP SDK (McpServer, StreamableHTTPServerTransport) plus all external
 * dependencies, then test through the HTTP interface. This avoids the infinite-
 * recursion stack overflow that occurs when real SDK transports close.
 */

import { jest, describe, it, expect, beforeAll } from '@jest/globals';

// ── Environment setup (before any imports) ──────────────────────────────────

process.env.NODE_ENV = 'development';
process.env.HUBSPOT_ACCESS_TOKEN = 'test-token-for-sdk-tests-minimum-20-chars';
process.env.LOG_LEVEL = 'error';
process.env.METRICS_ENABLED = 'false';
process.env.PORT = '49152'; // Use high port to avoid EADDRINUSE with dev server

// ── Mock MCP SDK to avoid real transport lifecycle issues ────────────────────

// Track mock transport instances for assertion
const mockTransportInstances: Array<{
  sessionId: string | null;
  handleRequest: jest.Mock;
  close: jest.Mock;
  onclose: (() => void) | null;
  onerror: ((error: Error) => void) | null;
}> = [];

jest.unstable_mockModule('@modelcontextprotocol/sdk/server/streamableHttp.js', () => ({
  StreamableHTTPServerTransport: jest.fn().mockImplementation((opts: {
    sessionIdGenerator: () => string;
    eventStore: unknown;
    onsessioninitialized: (id: string) => void;
  }) => {
    const sessionId = opts.sessionIdGenerator();
    const instance = {
      sessionId,
      handleRequest: jest.fn().mockImplementation(
        async (
          req: { body?: Record<string, unknown> },
          res: { setHeader: (k: string, v: string) => void; json: (body: unknown) => void }
        ) => {
          // Simulate MCP SDK behavior: set session header and return JSON-RPC response
          res.setHeader('mcp-session-id', sessionId);
          const body = req.body as Record<string, unknown> | undefined;
          res.json({
            jsonrpc: '2.0',
            id: body?.id ?? null,
            result: {
              protocolVersion: '2025-03-26',
              capabilities: { tools: {} },
              serverInfo: { name: 'hubspot-mcp', version: '0.1.0' },
            },
          });
        }
      ),
      close: jest.fn(),
      onclose: null as (() => void) | null,
      onerror: null as ((error: Error) => void) | null,
    };
    // Fire onsessioninitialized synchronously so createSession() runs before response
    opts.onsessioninitialized(sessionId);
    mockTransportInstances.push(instance);
    return instance;
  }),
}));

// Mock isInitializeRequest to recognize our test requests
jest.unstable_mockModule('@modelcontextprotocol/sdk/types.js', () => ({
  isInitializeRequest: jest.fn((body: Record<string, unknown>) => {
    return body && body.method === 'initialize';
  }),
  JSONRPCMessage: {},
}));

// Mock McpServer to avoid real tool registration and transport wiring
const mockMcpServerInstances: Array<{ connect: jest.Mock; close: jest.Mock }> = [];

jest.unstable_mockModule('@modelcontextprotocol/sdk/server/mcp.js', () => ({
  McpServer: jest.fn().mockImplementation(() => {
    const instance = {
      connect: jest.fn<(transport: unknown) => Promise<void>>().mockResolvedValue(undefined),
      close: jest.fn<() => Promise<void>>().mockResolvedValue(undefined),
    };
    mockMcpServerInstances.push(instance);
    return instance;
  }),
}));

// ── Mock database startup (top-level await in module) ───────────────────────

jest.unstable_mockModule('../src/core/database-startup.js', () => ({
  initializeDatabaseOnStartup: jest.fn<() => Promise<void>>().mockResolvedValue(undefined),
}));

// ── Mock context providers (avoid real HubSpot API calls) ───────────────────

const mockContextRegistry = {
  register: jest.fn(),
  initializeAll: jest.fn<(apiKey: string) => Promise<void>>().mockResolvedValue(undefined),
  getStats: jest.fn().mockReturnValue({ totalProviders: 1, initializedProviders: 1 }),
  getContext: jest.fn().mockReturnValue({}),
};

jest.unstable_mockModule('../src/core/context/index.js', () => ({
  ContextRegistry: jest.fn(() => mockContextRegistry),
  DealPipelineContextProvider: jest.fn(),
  CustomObjectSchemaContextProvider: jest.fn(),
}));

// ── Mock meta-tools factory ─────────────────────────────────────────────────

const mockToolFactory = {
  registerAllTools: jest.fn<(server: unknown, delegator: unknown) => Promise<void>>().mockResolvedValue(undefined),
};

jest.unstable_mockModule('../src/core/meta-tools-factory.js', () => ({
  MetaToolsRegistrationFactory: jest.fn(() => mockToolFactory),
}));

// ── Mock BcpToolDelegator ───────────────────────────────────────────────────

jest.unstable_mockModule('../src/core/bcp-tool-delegator.js', () => ({
  BcpToolDelegator: jest.fn(() => ({
    getCacheStats: jest.fn().mockReturnValue({ bcpCount: 5, toolCount: 10 }),
    delegate: jest.fn(),
  })),
}));

// ── Mock logger to suppress output ──────────────────────────────────────────

const noopFn = jest.fn();
jest.unstable_mockModule('../src/utils/logger.js', () => ({
  createLogger: jest.fn(() => ({
    info: noopFn,
    warn: noopFn,
    error: noopFn,
    debug: noopFn,
    fatal: noopFn,
  })),
  // http-server-sdk.ts also imports createLogSampler; the mock must export it
  // (an unmocked named export makes the ESM linker throw). Return a no-op
  // sampler matching the (key, level, obj, msg) => void signature.
  createLogSampler: jest.fn(() => noopFn),
}));

// ── Import after all mocks ──────────────────────────────────────────────────

import request from 'supertest';
import type { Express } from 'express';

let app: Express;

beforeAll(async () => {
  const mod = await import('../src/http-server-sdk.js');
  app = mod.default;
});

// ── Tests ───────────────────────────────────────────────────────────────────

describe('HTTP Server SDK (http-server-sdk.ts)', () => {

  // ── Health Endpoint ─────────────────────────────────────────────────────

  describe('GET /health', () => {
    it('should return healthy status with session and server info', async () => {
      const res = await request(app)
        .get('/health')
        .expect(200);

      expect(res.body.status).toBe('healthy');
      expect(res.body.service).toBe('hubspot-mcp-sdk');
      expect(res.body.version).toBe('0.1.0');
      expect(res.body.timestamp).toBeDefined();
      expect(res.body.sessions).toBeDefined();
      expect(typeof res.body.sessions.active).toBe('number');
      expect(typeof res.body.sessions.total).toBe('number');
      expect(typeof res.body.sessions.averageAgeMs).toBe('number');
      expect(res.body.server).toBeDefined();
      // bcpCount/toolCount are 0 until first session triggers initializeGlobalSingletons
      expect(typeof res.body.server.bcpCount).toBe('number');
      expect(typeof res.body.server.toolCount).toBe('number');
      expect(res.body.tools).toEqual(['hubspot_getTools', 'hubspot_useTools']);
      expect(res.body.architecture).toBe('meta-tools');
    });

    it('should report delegator stats after session initialization triggers singletons', async () => {
      // Create a session to trigger initializeGlobalSingletons
      await request(app)
        .post('/mcp')
        .set('Content-Type', 'application/json')
        .send({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: {
            protocolVersion: '2025-03-26',
            capabilities: {},
            clientInfo: { name: 'stats-test', version: '1.0.0' },
          },
        })
        .expect(200);

      // Now health should show delegator stats
      const res = await request(app).get('/health').expect(200);
      expect(res.body.server.bcpCount).toBe(5);
      expect(res.body.server.toolCount).toBe(10);
    });
  });

  // ── MCP POST — Invalid Requests ───────────────────────────────────────

  describe('POST /mcp — invalid requests', () => {
    it('should reject non-init request without session ID (400)', async () => {
      const res = await request(app)
        .post('/mcp')
        .set('Content-Type', 'application/json')
        .send({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/list',
        })
        .expect(400);

      expect(res.body.jsonrpc).toBe('2.0');
      expect(res.body.error).toBeDefined();
      expect(res.body.error.code).toBe(-32000);
      expect(res.body.error.message).toMatch(/not an initialization request/i);
    });

    it('should reject request with unknown/expired session ID (404, one re-init signal)', async () => {
      // Change 3 / H1: an unknown session record returns 404 / -32001
      // 'Session not found' to match the SDK's validateSession mismatch path,
      // so the client gets ONE consistent re-initialize signal. The status
      // code is the load-bearing signal; error.data is belt-and-suspenders.
      const res = await request(app)
        .post('/mcp')
        .set('Content-Type', 'application/json')
        .set('mcp-session-id', 'nonexistent-session-id')
        .send({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/list',
        })
        .expect(404);

      expect(res.body.jsonrpc).toBe('2.0');
      expect(res.body.error.code).toBe(-32001);
      expect(res.body.error.message).toMatch(/session not found/i);
      expect(res.body.error.data).toEqual({ reason: 'session_not_found', action: 'reinitialize' });
    });
  });

  // ── Session Creation via Initialize ───────────────────────────────────

  describe('POST /mcp — initialize (session creation)', () => {
    it('should create a new session on valid initialize request', async () => {
      const res = await request(app)
        .post('/mcp')
        .set('Content-Type', 'application/json')
        .send({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: {
            protocolVersion: '2025-03-26',
            capabilities: {},
            clientInfo: { name: 'test-client', version: '1.0.0' },
          },
        });

      expect(res.status).toBe(200);
      expect(res.headers['mcp-session-id']).toBeDefined();
      expect(typeof res.headers['mcp-session-id']).toBe('string');
      expect(res.body.jsonrpc).toBe('2.0');
      expect(res.body.result).toBeDefined();
    });

    it('should create per-session McpServer (not reuse global)', async () => {
      const countBefore = mockMcpServerInstances.length;

      // Create two sessions
      const res1 = await request(app)
        .post('/mcp')
        .set('Content-Type', 'application/json')
        .send({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: {
            protocolVersion: '2025-03-26',
            capabilities: {},
            clientInfo: { name: 'client-1', version: '1.0.0' },
          },
        });
      expect(res1.status).toBe(200);

      const res2 = await request(app)
        .post('/mcp')
        .set('Content-Type', 'application/json')
        .send({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: {
            protocolVersion: '2025-03-26',
            capabilities: {},
            clientInfo: { name: 'client-2', version: '1.0.0' },
          },
        });
      expect(res2.status).toBe(200);

      // Different session IDs
      expect(res1.headers['mcp-session-id']).not.toBe(res2.headers['mcp-session-id']);

      // At least 2 new McpServer instances created
      expect(mockMcpServerInstances.length).toBeGreaterThanOrEqual(countBefore + 2);
    });

    it('should connect McpServer to transport on init', async () => {
      const countBefore = mockMcpServerInstances.length;

      await request(app)
        .post('/mcp')
        .set('Content-Type', 'application/json')
        .send({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: {
            protocolVersion: '2025-03-26',
            capabilities: {},
            clientInfo: { name: 'connect-test', version: '1.0.0' },
          },
        })
        .expect(200);

      const newest = mockMcpServerInstances[mockMcpServerInstances.length - 1];
      expect(newest.connect).toHaveBeenCalledTimes(1);
    });

    it('should register meta-tools on each new session McpServer', async () => {
      const callsBefore = mockToolFactory.registerAllTools.mock.calls.length;

      await request(app)
        .post('/mcp')
        .set('Content-Type', 'application/json')
        .send({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: {
            protocolVersion: '2025-03-26',
            capabilities: {},
            clientInfo: { name: 'meta-tools-test', version: '1.0.0' },
          },
        })
        .expect(200);

      expect(mockToolFactory.registerAllTools.mock.calls.length).toBeGreaterThan(callsBefore);
    });
  });

  // ── MCP GET (SSE) ─────────────────────────────────────────────────────

  describe('GET /mcp (SSE)', () => {
    it('should reject without session ID (400)', async () => {
      const res = await request(app).get('/mcp').expect(400);
      expect(res.text).toMatch(/missing session id/i);
    });

    it('should reject with invalid session ID (400)', async () => {
      const res = await request(app)
        .get('/mcp')
        .set('mcp-session-id', 'nonexistent')
        .expect(400);
      expect(res.text).toMatch(/invalid or expired/i);
    });
  });

  // ── MCP DELETE (session termination) ──────────────────────────────────

  describe('DELETE /mcp', () => {
    it('should reject without session ID (400)', async () => {
      const res = await request(app).delete('/mcp').expect(400);
      expect(res.text).toMatch(/missing session id/i);
    });

    it('should handle non-existent session gracefully (200)', async () => {
      const res = await request(app)
        .delete('/mcp')
        .set('mcp-session-id', 'already-gone')
        .expect(200);
      expect(res.text).toMatch(/not found|already terminated/i);
    });
  });

  // ── Session Lifecycle ─────────────────────────────────────────────────

  describe('Session lifecycle', () => {
    it('should track sessions in health endpoint stats', async () => {
      const before = await request(app).get('/health').expect(200);
      const baseTotal = before.body.sessions.total;

      await request(app)
        .post('/mcp')
        .set('Content-Type', 'application/json')
        .send({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: {
            protocolVersion: '2025-03-26',
            capabilities: {},
            clientInfo: { name: 'counter-test', version: '1.0.0' },
          },
        })
        .expect(200);

      const after = await request(app).get('/health').expect(200);
      expect(after.body.sessions.total).toBeGreaterThanOrEqual(baseTotal + 1);
    });

    it('should use existing session transport for subsequent requests', async () => {
      const initRes = await request(app)
        .post('/mcp')
        .set('Content-Type', 'application/json')
        .send({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: {
            protocolVersion: '2025-03-26',
            capabilities: {},
            clientInfo: { name: 'reuse-test', version: '1.0.0' },
          },
        });

      const sessionId = initRes.headers['mcp-session-id'] as string;
      const transport = mockTransportInstances.find(t => t.sessionId === sessionId);
      expect(transport).toBeDefined();

      const callsBefore = transport!.handleRequest.mock.calls.length;

      // Send follow-up request on same session
      await request(app)
        .post('/mcp')
        .set('Content-Type', 'application/json')
        .set('mcp-session-id', sessionId)
        .send({
          jsonrpc: '2.0',
          method: 'notifications/initialized',
        });

      // Transport should have received additional handleRequest call
      expect(transport!.handleRequest.mock.calls.length).toBeGreaterThan(callsBefore);
    });
  });

  // ── CRITICAL: Heartbeat / Zombie Session Regression ───────────────────

  describe('Zombie session regression (sendHeartbeat must NOT update lastActivity)', () => {
    /**
     * BUG: sendHeartbeat() updated session.lastActivity, preventing stale
     *      session cleanup. Sessions accumulated as "zombies" forever.
     *
     * FIX: sendHeartbeat() no longer updates lastActivity (lines 353-355).
     *      Only real requests via getSession() update it.
     *
     * Since SessionManager is not exported, we verify through observable
     * behavior: a terminated session is properly removed and not kept alive.
     */

    it('terminated session is removed and not usable (heartbeat cannot prevent cleanup)', async () => {
      // Create session
      const initRes = await request(app)
        .post('/mcp')
        .set('Content-Type', 'application/json')
        .send({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: {
            protocolVersion: '2025-03-26',
            capabilities: {},
            clientInfo: { name: 'zombie-test', version: '1.0.0' },
          },
        });

      expect(initRes.status).toBe(200);
      const sessionId = initRes.headers['mcp-session-id'] as string;

      const beforeHealth = await request(app).get('/health').expect(200);
      const countBefore = beforeHealth.body.sessions.total;

      // Terminate session
      await request(app)
        .delete('/mcp')
        .set('mcp-session-id', sessionId);

      // Session count should decrease
      const afterHealth = await request(app).get('/health').expect(200);
      expect(afterHealth.body.sessions.total).toBeLessThan(countBefore);

      // Terminated session should be rejected with the 404 re-init signal
      // (Change 3 / H1 — unknown session record → 404 / -32001).
      const postDelete = await request(app)
        .post('/mcp')
        .set('Content-Type', 'application/json')
        .set('mcp-session-id', sessionId)
        .send({
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/list',
        })
        .expect(404);

      expect(postDelete.body.error.code).toBe(-32001);
      expect(postDelete.body.error.message).toMatch(/session not found/i);
    });

    it('session closeSession calls mcpServer.close', async () => {
      // Create session
      const initRes = await request(app)
        .post('/mcp')
        .set('Content-Type', 'application/json')
        .send({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: {
            protocolVersion: '2025-03-26',
            capabilities: {},
            clientInfo: { name: 'close-test', version: '1.0.0' },
          },
        });

      const sessionId = initRes.headers['mcp-session-id'] as string;

      // Find the McpServer instance created for this session (the most recent one)
      const mcpInstance = mockMcpServerInstances[mockMcpServerInstances.length - 1];
      const closeBefore = mcpInstance.close.mock.calls.length;

      // Delete session — should trigger closeSession which calls mcpServer.close
      await request(app)
        .delete('/mcp')
        .set('mcp-session-id', sessionId);

      expect(mcpInstance.close.mock.calls.length).toBeGreaterThan(closeBefore);
    });
  });

  // ── Error Handling ────────────────────────────────────────────────────

  describe('Error handling', () => {
    it('should return 500 with JSON-RPC error on internal failure', async () => {
      mockToolFactory.registerAllTools.mockRejectedValueOnce(
        new Error('Simulated tool registration failure')
      );

      const res = await request(app)
        .post('/mcp')
        .set('Content-Type', 'application/json')
        .send({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: {
            protocolVersion: '2025-03-26',
            capabilities: {},
            clientInfo: { name: 'error-test', version: '1.0.0' },
          },
        })
        .expect(500);

      expect(res.body.jsonrpc).toBe('2.0');
      expect(res.body.error).toBeDefined();
      expect(res.body.error.code).toBe(-32603);
      expect(res.body.error.message).toMatch(/internal server error/i);
    });
  });

  // ── CORS ──────────────────────────────────────────────────────────────

  describe('CORS headers', () => {
    it('should include Access-Control-Allow-Origin: *', async () => {
      const res = await request(app)
        .get('/health')
        .set('Origin', 'https://example.com')
        .expect(200);

      expect(res.headers['access-control-allow-origin']).toBe('*');
    });
  });

  // ── T2: session-not-found code split (Change 3 / H1) ──────────────────
  //
  // The auditor flagged that the 404/-32001 (unknown session RECORD) vs
  // 400/-32000 (header-absent / non-init) split must be exercised BOTH ways,
  // not just asserted once. The unknown-record→404 case is covered above; here
  // we pin the contrast directly so a future regression that collapses the two
  // paths to one code is caught.

  describe('T2 — session-not-found vs bad-request code split', () => {
    it('unknown session RECORD (header present) → 404 / -32001 with reinitialize action', async () => {
      const res = await request(app)
        .post('/mcp')
        .set('Content-Type', 'application/json')
        .set('mcp-session-id', 'unknown-but-well-formed')
        .send({ jsonrpc: '2.0', id: 7, method: 'tools/list' })
        .expect(404);

      expect(res.body.error.code).toBe(-32001);
      expect(res.body.error.message).toMatch(/session not found/i);
      expect(res.body.error.data).toEqual({ reason: 'session_not_found', action: 'reinitialize' });
    });

    it('NO session header on a non-init POST → 400 / -32000 (genuine bad request, unchanged)', async () => {
      const res = await request(app)
        .post('/mcp')
        .set('Content-Type', 'application/json')
        .send({ jsonrpc: '2.0', id: 8, method: 'tools/list' })
        .expect(400);

      expect(res.body.error.code).toBe(-32000);
      expect(res.body.error.message).toMatch(/not an initialization request/i);
      // The 400 path must NOT carry the reinitialize action (it is not a
      // session-loss signal — it is a malformed request).
      expect(res.body.error.data).toBeUndefined();
    });

    it('the two reject paths return DISTINCT status codes (404 != 400)', async () => {
      const unknownRecord = await request(app)
        .post('/mcp')
        .set('mcp-session-id', 'ghost')
        .send({ jsonrpc: '2.0', id: 9, method: 'tools/list' });

      const noHeader = await request(app)
        .post('/mcp')
        .send({ jsonrpc: '2.0', id: 10, method: 'tools/list' });

      expect(unknownRecord.status).toBe(404);
      expect(noHeader.status).toBe(400);
      expect(unknownRecord.status).not.toBe(noHeader.status);
    });
  });

  // ── T3: churn does not wedge (responsiveness under open/close load) ───────
  //
  // Drive a burst of session open + terminate cycles and interleave /health
  // polls. /health must keep returning 200 throughout — i.e. the event loop is
  // not starved and the server stays responsive under churn. (With the SDK
  // mocked this is a logic-level responsiveness check, not a real load test;
  // the production-scale assertion lives in the design's acceptance target.)

  describe('T3 — churn does not wedge the server', () => {
    it('stays responsive (/health 200) across many rapid open/close cycles', async () => {
      const CYCLES = 50;
      for (let i = 0; i < CYCLES; i++) {
        const init = await request(app)
          .post('/mcp')
          .set('Content-Type', 'application/json')
          .send({
            jsonrpc: '2.0',
            id: i,
            method: 'initialize',
            params: {
              protocolVersion: '2025-03-26',
              capabilities: {},
              clientInfo: { name: `churn-${i}`, version: '1.0.0' },
            },
          });
        expect(init.status).toBe(200);
        const sid = init.headers['mcp-session-id'] as string;

        // Terminate it.
        await request(app).delete('/mcp').set('mcp-session-id', sid);

        // Interleave a health poll every few cycles — must stay 200.
        if (i % 10 === 0) {
          const health = await request(app).get('/health');
          expect(health.status).toBe(200);
          expect(health.body.status).toBe('healthy');
        }
      }

      // Final health check: server still responsive.
      const final = await request(app).get('/health').expect(200);
      expect(final.body.status).toBe('healthy');
    });
  });

  // ── T6: SIGTERM graceful shutdown is unchanged (C2 regression) ────────────
  //
  // Change 2 must NOT have weakened the intentional-shutdown path. We cannot
  // actually send SIGTERM (it would kill the jest worker), so we assert the
  // contract structurally: a SIGTERM listener is registered, and the
  // uncaughtException/unhandledRejection handlers Change 2 modified are ALSO
  // present — i.e. Change 2 added crash handling without removing C2's drain.

  describe('T6 — SIGTERM graceful shutdown preserved (C2)', () => {
    it('a SIGTERM listener is registered (graceful drain path intact)', () => {
      expect(process.listenerCount('SIGTERM')).toBeGreaterThan(0);
    });

    it('a SIGINT listener is registered (shutdown path intact)', () => {
      expect(process.listenerCount('SIGINT')).toBeGreaterThan(0);
    });

    it('uncaughtException / unhandledRejection handlers are registered (Change 2)', () => {
      expect(process.listenerCount('uncaughtException')).toBeGreaterThan(0);
      expect(process.listenerCount('unhandledRejection')).toBeGreaterThan(0);
    });
  });

  // ── Security Middleware ───────────────────────────────────────────────

  describe('Security middleware', () => {
    it('should include security headers in responses', async () => {
      const res = await request(app).get('/health').expect(200);
      expect(res.headers['x-content-type-options']).toBeDefined();
    });
  });
});
