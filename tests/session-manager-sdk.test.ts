/**
 * SessionManager Unit Tests
 * Location: tests/session-manager-sdk.test.ts
 *
 * Focused tests for src/core/session-manager-sdk.ts — the session lifecycle
 * manager for the SDK-based MCP HTTP server. Validates heartbeat zombie-session
 * fix, stale session cleanup, and session CRUD operations.
 */

import { jest, describe, it, expect, beforeEach, afterEach } from '@jest/globals';

// ── Environment setup (before any imports) ──────────────────────────────────

process.env.NODE_ENV = 'test';
process.env.HUBSPOT_ACCESS_TOKEN = 'test-token-for-session-mgr-min-20-chars';
process.env.LOG_LEVEL = 'error';

// ── Mock logger to suppress output ──────────────────────────────────────────

jest.unstable_mockModule('../src/utils/logger.js', () => ({
  createLogger: jest.fn(() => ({
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  })),
}));

// ── Mock MCP SDK modules ────────────────────────────────────────────────────

jest.unstable_mockModule('@modelcontextprotocol/sdk/server/mcp.js', () => ({
  McpServer: jest.fn().mockImplementation(() => ({
    close: jest.fn(),
  })),
}));

jest.unstable_mockModule('@modelcontextprotocol/sdk/server/streamableHttp.js', () => ({
  StreamableHTTPServerTransport: jest.fn().mockImplementation(() => ({
    close: jest.fn(),
    handleRequest: jest.fn(),
  })),
}));

// ── Helper: create mock dependencies for createSession ──────────────────────

function createMockDeps() {
  return {
    transport: {
      close: jest.fn(),
      handleRequest: jest.fn(),
    } as any,
    mcpServer: {
      close: jest.fn(),
    } as any,
    eventStore: {
      cleanupStream: jest.fn(),
      cleanup: jest.fn(),
    } as any,
  };
}

// ── Tests ───────────────────────────────────────────────────────────────────

describe('SessionManager', () => {
  let SessionManager: typeof import('../src/core/session-manager-sdk.js').SessionManager;
  let sm: InstanceType<typeof SessionManager>;

  beforeEach(async () => {
    jest.useFakeTimers();
    const mod = await import('../src/core/session-manager-sdk.js');
    SessionManager = mod.SessionManager;
    sm = new SessionManager();
  });

  afterEach(() => {
    sm.shutdown();
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  // ── createSession ───────────────────────────────────────────────────────

  describe('createSession()', () => {
    it('creates a session and increments session count', () => {
      const deps = createMockDeps();
      sm.createSession('s1', deps.transport, deps.mcpServer, deps.eventStore);

      expect(sm.getSessionCount()).toBe(1);
    });

    it('session has correct initial status ("initializing")', () => {
      const deps = createMockDeps();
      sm.createSession('s1', deps.transport, deps.mcpServer, deps.eventStore);

      const session = sm.getSession('s1');
      // getSession updates lastActivity, but status should be initializing
      // Actually getSession returns the session — we need to check status
      // Note: getSession() updates lastActivity as a side effect
      expect(session).toBeDefined();
      expect(session!.status).toBe('initializing');
    });

    it('session has createdAt and lastActivity set to Date.now()', () => {
      const now = Date.now();
      const deps = createMockDeps();
      sm.createSession('s1', deps.transport, deps.mcpServer, deps.eventStore);

      const session = sm.getSession('s1');
      expect(session!.createdAt).toBe(now);
      // lastActivity may have been updated by getSession() — but since fake timers
      // haven't advanced, it should still equal now
      expect(session!.lastActivity).toBe(now);
    });

    it('replaces existing session with same id', () => {
      const deps1 = createMockDeps();
      const deps2 = createMockDeps();

      sm.createSession('s1', deps1.transport, deps1.mcpServer, deps1.eventStore);
      sm.createSession('s1', deps2.transport, deps2.mcpServer, deps2.eventStore);

      expect(sm.getSessionCount()).toBe(1);
      // Old session's eventStore should have been cleaned up
      expect(deps1.eventStore.cleanupStream).toHaveBeenCalledWith('s1');
      expect(deps1.eventStore.cleanup).toHaveBeenCalled();
    });
  });

  // ── Heartbeat zombie-session fix (KEY TEST) ─────────────────────────────

  describe('sendHeartbeat() zombie-session fix', () => {
    it('sendHeartbeat does NOT update lastActivity', () => {
      const deps = createMockDeps();
      sm.createSession('s1', deps.transport, deps.mcpServer, deps.eventStore);

      // Set session to active (heartbeat only fires for active sessions)
      sm.updateSessionStatus('s1', 'active');

      // Record lastActivity AFTER updateSessionStatus (which does update it)
      const session = sm['sessions'].get('s1')!;
      const originalActivity = session.lastActivity;

      // Advance time by 5 seconds
      jest.advanceTimersByTime(5000);

      // Directly invoke the private sendHeartbeat via the heartbeat interval
      // The interval fires every 30s, so advance to trigger it
      jest.advanceTimersByTime(25000); // total 30s — triggers heartbeat

      // lastActivity must NOT have changed
      expect(session.lastActivity).toBe(originalActivity);
    });

    it('heartbeat fires at HEARTBEAT_INTERVAL_MS (30s) intervals', () => {
      const deps = createMockDeps();
      sm.createSession('s1', deps.transport, deps.mcpServer, deps.eventStore);
      sm.updateSessionStatus('s1', 'active');

      const session = sm['sessions'].get('s1')!;
      const originalActivity = session.lastActivity;

      // Advance 29s — heartbeat should NOT have fired yet, lastActivity unchanged
      jest.advanceTimersByTime(29000);
      expect(session.lastActivity).toBe(originalActivity);

      // Advance 1 more second (30s total) — heartbeat fires, but lastActivity still unchanged
      jest.advanceTimersByTime(1000);
      expect(session.lastActivity).toBe(originalActivity);

      // Advance another full interval (60s total) — still unchanged
      jest.advanceTimersByTime(30000);
      expect(session.lastActivity).toBe(originalActivity);
    });

    it('heartbeat does not fire for non-active sessions', () => {
      const deps = createMockDeps();
      sm.createSession('s1', deps.transport, deps.mcpServer, deps.eventStore);
      // Session starts as 'initializing' — heartbeat should be a no-op

      const session = sm['sessions'].get('s1')!;
      const originalActivity = session.lastActivity;

      jest.advanceTimersByTime(30000); // trigger heartbeat interval
      expect(session.lastActivity).toBe(originalActivity);
    });
  });

  // ── closeSession ────────────────────────────────────────────────────────

  describe('closeSession()', () => {
    it('removes session from internal map', async () => {
      const deps = createMockDeps();
      sm.createSession('s1', deps.transport, deps.mcpServer, deps.eventStore);
      expect(sm.getSessionCount()).toBe(1);

      await sm.closeSession('s1');
      expect(sm.getSessionCount()).toBe(0);
    });

    it('calls eventStore.cleanup() and eventStore.cleanupStream()', async () => {
      const deps = createMockDeps();
      sm.createSession('s1', deps.transport, deps.mcpServer, deps.eventStore);

      await sm.closeSession('s1');

      expect(deps.eventStore.cleanupStream).toHaveBeenCalledWith('s1');
      expect(deps.eventStore.cleanup).toHaveBeenCalled();
    });

    it('closes transport and mcpServer', async () => {
      const deps = createMockDeps();
      sm.createSession('s1', deps.transport, deps.mcpServer, deps.eventStore);

      await sm.closeSession('s1');

      expect(deps.transport.close).toHaveBeenCalled();
      expect(deps.mcpServer.close).toHaveBeenCalled();
    });

    it('is a no-op for unknown session ids', async () => {
      // Should not throw
      await sm.closeSession('nonexistent');
      expect(sm.getSessionCount()).toBe(0);
    });
  });

  // ── cleanupStaleSessions ────────────────────────────────────────────────

  describe('cleanupStaleSessions()', () => {
    it('removes sessions older than SESSION_TIMEOUT_MS (10 min)', async () => {
      const deps = createMockDeps();
      sm.createSession('s1', deps.transport, deps.mcpServer, deps.eventStore);

      expect(sm.getSessionCount()).toBe(1);

      // Advance past 10-minute timeout
      jest.advanceTimersByTime(10 * 60 * 1000 + 1);

      // Manually call cleanup (the interval calls it every 60s too)
      sm.cleanupStaleSessions();

      // closeSession is async — flush microtasks so sessions.delete() runs
      await Promise.resolve();

      expect(sm.getSessionCount()).toBe(0);
    });

    it('does not remove sessions within timeout window', () => {
      const deps = createMockDeps();
      sm.createSession('s1', deps.transport, deps.mcpServer, deps.eventStore);

      // Advance 9 minutes — within timeout
      jest.advanceTimersByTime(9 * 60 * 1000);
      sm.cleanupStaleSessions();

      expect(sm.getSessionCount()).toBe(1);
    });

    it('removes sessions with status "closing"', async () => {
      const deps = createMockDeps();
      sm.createSession('s1', deps.transport, deps.mcpServer, deps.eventStore);
      sm.updateSessionStatus('s1', 'closing');

      sm.cleanupStaleSessions();
      await Promise.resolve();

      expect(sm.getSessionCount()).toBe(0);
    });

    it('periodic cleanup runs via setInterval (every 60s)', async () => {
      const deps = createMockDeps();
      sm.createSession('s1', deps.transport, deps.mcpServer, deps.eventStore);

      // Advance 10 min + 60s — past timeout AND past the 60s cleanup interval
      jest.advanceTimersByTime(10 * 60 * 1000 + 60 * 1000);

      // closeSession is async — flush microtasks
      await Promise.resolve();

      // Session should have been auto-cleaned
      expect(sm.getSessionCount()).toBe(0);
    });

    // ── T8: re-entrancy guard (Change 4 / H3, mcp-log-flood-fix-design.md §7) ─
    //
    // cleanupStaleSessions awaits closeSession per stale id; if a second tick
    // fires while the first pass is still closing, the cleanupRunning guard must
    // early-return so the same stale set is not enumerated and closed twice.

    it('re-entrancy guard: a second concurrent call is a no-op while the first is in flight', async () => {
      // Make closeSession suspend mid-pass: mcpServer.close returns a promise we
      // control. While the first cleanup is awaiting it, fire a second cleanup —
      // the guard must make it return immediately without touching the session.
      let releaseClose!: () => void;
      const closeGate = new Promise<void>((resolve) => {
        releaseClose = resolve;
      });

      const deps = createMockDeps();
      // closeSession awaits session.mcpServer.close?.() — gate it.
      deps.mcpServer.close = jest.fn(() => closeGate);

      sm.createSession('s1', deps.transport, deps.mcpServer, deps.eventStore);
      sm.updateSessionStatus('s1', 'closing'); // makes it stale immediately

      // First pass — do NOT await; it suspends inside closeSession at the gate.
      const firstPass = sm.cleanupStaleSessions();
      // Let it run up to the awaited mcpServer.close.
      await Promise.resolve();

      // eventStore.cleanupStream is called once by the in-flight closeSession.
      expect(deps.eventStore.cleanupStream).toHaveBeenCalledTimes(1);

      // Second pass while the first is suspended — guard must early-return.
      await sm.cleanupStaleSessions();

      // No second close attempt on the same session: cleanupStream still 1.
      expect(deps.eventStore.cleanupStream).toHaveBeenCalledTimes(1);

      // Release the gate and let the first pass finish.
      releaseClose();
      await firstPass;

      expect(sm.getSessionCount()).toBe(0);
      expect(deps.eventStore.cleanupStream).toHaveBeenCalledTimes(1);
    });

    it('re-entrancy guard resets after a pass completes (next tick runs normally)', async () => {
      const deps1 = createMockDeps();
      sm.createSession('s1', deps1.transport, deps1.mcpServer, deps1.eventStore);
      sm.updateSessionStatus('s1', 'closing');

      // First pass completes fully (no gating).
      await sm.cleanupStaleSessions();
      expect(sm.getSessionCount()).toBe(0);

      // A fresh stale session on a later tick must still be cleaned — proving
      // the guard was reset in the finally block, not stuck true.
      const deps2 = createMockDeps();
      sm.createSession('s2', deps2.transport, deps2.mcpServer, deps2.eventStore);
      sm.updateSessionStatus('s2', 'closing');

      await sm.cleanupStaleSessions();
      expect(sm.getSessionCount()).toBe(0);
      expect(deps2.eventStore.cleanupStream).toHaveBeenCalledWith('s2');
    });
  });

  // ── getSession ──────────────────────────────────────────────────────────

  describe('getSession()', () => {
    it('returns undefined for unknown session id', () => {
      expect(sm.getSession('nonexistent')).toBeUndefined();
    });

    it('updates lastActivity on access (real user activity)', () => {
      const deps = createMockDeps();
      sm.createSession('s1', deps.transport, deps.mcpServer, deps.eventStore);

      const originalActivity = sm['sessions'].get('s1')!.lastActivity;

      // Advance time, then access via getSession
      jest.advanceTimersByTime(5000);
      const session = sm.getSession('s1');

      expect(session!.lastActivity).toBe(originalActivity + 5000);
    });

    it('returns undefined for closed sessions', async () => {
      const deps = createMockDeps();
      sm.createSession('s1', deps.transport, deps.mcpServer, deps.eventStore);
      sm.updateSessionStatus('s1', 'closed');

      expect(sm.getSession('s1')).toBeUndefined();
    });
  });

  // ── getSessionCount / getStats ──────────────────────────────────────────

  describe('getSessionCount() and getStats()', () => {
    it('reflects correct count after create/close', async () => {
      const deps1 = createMockDeps();
      const deps2 = createMockDeps();

      sm.createSession('s1', deps1.transport, deps1.mcpServer, deps1.eventStore);
      sm.createSession('s2', deps2.transport, deps2.mcpServer, deps2.eventStore);
      expect(sm.getSessionCount()).toBe(2);

      await sm.closeSession('s1');
      expect(sm.getSessionCount()).toBe(1);
    });

    it('getStats() returns active count and average age', () => {
      const deps1 = createMockDeps();
      const deps2 = createMockDeps();

      sm.createSession('s1', deps1.transport, deps1.mcpServer, deps1.eventStore);
      sm.updateSessionStatus('s1', 'active');
      sm.createSession('s2', deps2.transport, deps2.mcpServer, deps2.eventStore);

      const stats = sm.getStats();
      expect(stats.total).toBe(2);
      expect(stats.active).toBe(1);
      expect(stats.avgAge).toBe(0); // no time has passed
    });
  });

  // ── shutdown ────────────────────────────────────────────────────────────

  describe('shutdown()', () => {
    it('closes all sessions and clears cleanup interval', async () => {
      const deps1 = createMockDeps();
      const deps2 = createMockDeps();

      sm.createSession('s1', deps1.transport, deps1.mcpServer, deps1.eventStore);
      sm.createSession('s2', deps2.transport, deps2.mcpServer, deps2.eventStore);

      sm.shutdown();

      // closeSession is async — flush microtasks
      await Promise.resolve();

      // All sessions should be removed
      expect(sm.getSessionCount()).toBe(0);
    });
  });
});
