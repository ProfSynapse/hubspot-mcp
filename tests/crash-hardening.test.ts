/**
 * Crash-Hardening Tests
 * Location: tests/crash-hardening.test.ts
 *
 * Tests for Change 2 / H2 (mcp-log-flood-fix-design.md §5) implemented in
 * src/http-server-sdk.ts: the isFatalError classifier, the handleUncaught
 * fatal-vs-recoverable router, the 25/60s recoverable-crash circuit breaker,
 * and (commit 353180d) the try/catch re-entrancy guard around handleUncaught.
 *
 * ── Testability strategy (per teachback "most_likely_wrong") ────────────────
 * isFatalError and handleUncaught are MODULE-SCOPE closures over mutable module
 * state (serverListening, recoverableCrashCount, the shutdown closure) and are
 * NOT exported. The fatal branch routes into shutdown() → server.close(cb) →
 * process.exit, which is ASYNC and (with a real listening server) closes the
 * shared socket, leaking async exit calls across tests. To stay deterministic
 * we assert on the SYNCHRONOUS, side-effect-free observable that the classifier
 * produced — `logger.fatal(...)` for fatal vs the sampled `logger.error(...)`
 * 'uncaught-recoverable' line for recoverable — rather than racing the async
 * process.exit. We DO assert process.exit for the one synchronous exit path:
 * the 353180d catch branch, which calls process.exit(1) directly (not via
 * shutdown), and for that test we let shutdown's internals throw early.
 *
 * Handlers are driven through their REAL registered surface
 * (process.emit('uncaughtException' | 'unhandledRejection', ...)). process.exit
 * is spied to a no-op so no async shutdown callback can kill the worker. The
 * logger is a controllable mock; the REAL createLogSampler is used so the
 * recoverable path actually routes through a token bucket (made permissive so
 * 'error' lines are observable, not swallowed).
 *
 * Imported ONCE (beforeAll). The circuit-breaker counter is module-global and
 * persists across emits within the run; the breaker test drives a burst large
 * enough to trip regardless of residual count.
 */

import { jest, describe, it, expect, beforeAll, afterAll, beforeEach } from '@jest/globals';

// ── Environment (before imports) ────────────────────────────────────────────

process.env.NODE_ENV = 'development';
process.env.HUBSPOT_ACCESS_TOKEN = 'test-token-for-crash-hardening-min-20-chars';
process.env.LOG_LEVEL = 'error';
process.env.PORT = '49153'; // distinct high port (avoid clash with other suites)
process.env.LOG_SAMPLE_MAX_PER_SEC = '1000'; // permissive: recoverable lines observable

// ── Controllable logger mock ────────────────────────────────────────────────

const fatalMock = jest.fn();
const errorMock = jest.fn();
const warnMock = jest.fn();
const infoMock = jest.fn();
const debugMock = jest.fn();

// Use the REAL createLogSampler so recoverable errors route through a real
// token bucket; only createLogger is stubbed to our controllable sinks.
const actualLogger = await import('../src/utils/logger.js');

jest.unstable_mockModule('../src/utils/logger.js', () => ({
  createLogger: jest.fn(() => ({
    fatal: fatalMock,
    error: errorMock,
    warn: warnMock,
    info: infoMock,
    debug: debugMock,
  })),
  createLogSampler: actualLogger.createLogSampler,
}));

// ── Mock heavy side-effect deps so import is cheap and offline ──────────────

jest.unstable_mockModule('../src/core/database-startup.js', () => ({
  initializeDatabaseOnStartup: jest.fn<() => Promise<void>>().mockResolvedValue(undefined),
}));

jest.unstable_mockModule('../src/core/context/index.js', () => ({
  ContextRegistry: jest.fn(() => ({
    register: jest.fn(),
    initializeAll: jest.fn<(k: string) => Promise<void>>().mockResolvedValue(undefined),
    getStats: jest.fn().mockReturnValue({ totalProviders: 1, initializedProviders: 1 }),
    getContext: jest.fn().mockReturnValue({}),
  })),
  DealPipelineContextProvider: jest.fn(),
  CustomObjectSchemaContextProvider: jest.fn(),
}));

jest.unstable_mockModule('../src/core/meta-tools-factory.js', () => ({
  MetaToolsRegistrationFactory: jest.fn(() => ({
    registerAllTools: jest.fn<(s: unknown, d: unknown) => Promise<void>>().mockResolvedValue(undefined),
  })),
}));

jest.unstable_mockModule('../src/core/bcp-tool-delegator.js', () => ({
  BcpToolDelegator: jest.fn(() => ({
    getCacheStats: jest.fn().mockReturnValue({ bcpCount: 0, toolCount: 0 }),
    delegate: jest.fn(),
  })),
}));

jest.unstable_mockModule('@modelcontextprotocol/sdk/server/mcp.js', () => ({
  McpServer: jest.fn().mockImplementation(() => ({
    connect: jest.fn<(t: unknown) => Promise<void>>().mockResolvedValue(undefined),
    close: jest.fn<() => Promise<void>>().mockResolvedValue(undefined),
  })),
}));

jest.unstable_mockModule('@modelcontextprotocol/sdk/server/streamableHttp.js', () => ({
  StreamableHTTPServerTransport: jest.fn().mockImplementation(() => ({
    handleRequest: jest.fn(),
    close: jest.fn(),
    onclose: null,
    onerror: null,
  })),
}));

jest.unstable_mockModule('@modelcontextprotocol/sdk/types.js', () => ({
  isInitializeRequest: jest.fn(() => false),
  JSONRPCMessage: {},
}));

// ── Import the server (registers the uncaught handlers + app.listen) ─────────

let exitSpy: ReturnType<typeof jest.spyOn>;

/**
 * Wait until the server's app.listen callback has run (it sets serverListening
 * = true and logs a 'listening' banner). serverListening MUST be true for the
 * classifier to treat post-listen errors as recoverable rather than fatal.
 */
async function waitForListening(): Promise<void> {
  for (let i = 0; i < 100; i++) {
    const listened = infoMock.mock.calls.some(
      (c) => typeof c[1] === 'string' && /listening/i.test(c[1] as string)
    );
    if (listened) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error('server never reported listening — serverListening flag not set');
}

beforeAll(async () => {
  // Spy process.exit to a no-op so neither shutdown()'s async server.close
  // callback nor the 353180d catch path can kill the worker. Real sig is `never`.
  exitSpy = jest.spyOn(process, 'exit').mockImplementation(((_code?: number) => {
    return undefined as never;
  }) as unknown as typeof process.exit);

  await import('../src/http-server-sdk.js');
  await waitForListening();
}, 30000);

afterAll(async () => {
  // Do NOT restore the process.exit spy: the fatal-classification tests trigger
  // the real async shutdown() → server.close(cb) → process.exit(0), whose
  // callback fires on a later tick. If we restored the spy first, that leaked
  // async exit would hit jest's real-process.exit guard and crash the worker
  // AFTER the suite. Keep the no-op spy installed and drain pending macrotasks
  // so those async exits land harmlessly on the spy.
  await new Promise((r) => setTimeout(r, 50));
});

beforeEach(() => {
  fatalMock.mockReset();
  errorMock.mockReset();
  warnMock.mockReset();
  infoMock.mockReset();
  debugMock.mockReset();
  exitSpy.mockClear();
  fatalMock.mockImplementation(() => {}); // default: does not throw
});

// Helpers: emit through the REAL registered handlers.
function emitUncaught(err: unknown): void {
  process.emit('uncaughtException', err as Error);
}
function emitRejection(reason: unknown): void {
  (process.emit as unknown as (e: string, r: unknown, p: unknown) => boolean)(
    'unhandledRejection',
    reason,
    Promise.resolve()
  );
}

// Did the handler classify this as FATAL? Observable = the synchronous
// 'Fatal uncaught error' fatal-log (emitted before the async shutdown).
function loggedFatalClassification(): boolean {
  return fatalMock.mock.calls.some(
    (c) => typeof c[1] === 'string' && /fatal uncaught error/i.test(c[1] as string)
  );
}

// Did the handler classify this as RECOVERABLE? Observable = the sampled
// 'Recoverable uncaught error' error-log.
function loggedRecoverableClassification(): boolean {
  return errorMock.mock.calls.some(
    (c) => typeof c[1] === 'string' && /recoverable uncaught error/i.test(c[1] as string)
  );
}

describe('Crash hardening (Change 2 / H2)', () => {
  // ── T4: recoverable post-listen error does NOT exit ───────────────────────

  describe('T4 — recoverable post-listen errors continue, do not shut down', () => {
    it('a plain Error after listen is recoverable: logged at error, not fatal', () => {
      emitUncaught(new Error('per-session boom'));
      expect(loggedRecoverableClassification()).toBe(true);
      expect(loggedFatalClassification()).toBe(false);
    });

    it('a non-Error throw after listen is recoverable (not fatal)', () => {
      emitUncaught('a bare string rejection');
      expect(loggedRecoverableClassification()).toBe(true);
      expect(loggedFatalClassification()).toBe(false);
    });

    it('a recoverable unhandledRejection also routes to the recoverable path', () => {
      emitRejection(new Error('rejected promise'));
      expect(loggedRecoverableClassification()).toBe(true);
      expect(loggedFatalClassification()).toBe(false);
    });

    it('a generic Error with a non-fatal code (ECONNRESET) is recoverable (boundary)', () => {
      emitUncaught(Object.assign(new Error('plain'), { code: 'ECONNRESET' }));
      expect(loggedRecoverableClassification()).toBe(true);
      expect(loggedFatalClassification()).toBe(false);
    });
  });

  // ── T5: fatal classification (asserts the synchronous fatal-log, not the
  //        async process.exit which races across tests) ──────────────────────

  describe('T5 — fatal errors are classified fatal (→ shutdown)', () => {
    it.each([
      ['EADDRINUSE'],
      ['EACCES'],
      ['EADDRNOTAVAIL'],
    ])('listen-level code %s is fatal', (code) => {
      emitUncaught(Object.assign(new Error(`listen ${code}`), { code }));
      expect(loggedFatalClassification()).toBe(true);
      expect(loggedRecoverableClassification()).toBe(false);
    });

    it('a heap-OOM RangeError is fatal', () => {
      emitUncaught(new RangeError('Allocation failed - JavaScript heap out of memory'));
      expect(loggedFatalClassification()).toBe(true);
    });

    it('a non-RangeError "heap out of memory" message is fatal (regex branch)', () => {
      emitUncaught(new Error('FATAL ERROR: heap out of memory'));
      expect(loggedFatalClassification()).toBe(true);
    });
  });

  // ── T4b: handler-body throw → catch path exits once, no recursion (353180d) ─

  describe('T4b — handleUncaught try/catch re-entrancy guard (commit 353180d)', () => {
    it('when logger.fatal throws inside the fatal branch, the catch fires process.exit(1) exactly once and does not re-enter', () => {
      // Force the handler body to throw: a fatal error routes to logger.fatal,
      // which we make throw. The catch MUST console.error + process.exit(1)
      // (synchronous — directly in the catch, not via async shutdown).
      fatalMock.mockImplementation(() => {
        throw new Error('logger backend died');
      });

      const consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

      emitUncaught(Object.assign(new Error('listen EADDRINUSE'), { code: 'EADDRINUSE' }));

      // Catch path: exactly one synchronous process.exit(1).
      expect(exitSpy).toHaveBeenCalledTimes(1);
      expect(exitSpy).toHaveBeenCalledWith(1);
      // Last-resort console.error fired.
      expect(consoleErrorSpy).toHaveBeenCalled();
      // No recursion: logger.fatal was invoked exactly once (the throwing call),
      // not again from a re-entrant handleUncaught.
      expect(fatalMock).toHaveBeenCalledTimes(1);

      consoleErrorSpy.mockRestore();
    });
  });

  // ── T4 (circuit breaker): >25 recoverable in window → controlled shutdown ──

  describe('T4 — recoverable-crash circuit breaker (25 within 60s)', () => {
    it('exceeding UNCAUGHT_FATAL_THRESHOLD emits a direct (non-sampled) fatal log', () => {
      // The breaker counter is module-global; drive a burst that crosses 25
      // regardless of residual count, all within one 60s window (sub-second burst).
      for (let i = 0; i < 40; i++) {
        emitUncaught(new Error(`recoverable #${i}`));
      }

      // The breaker emits a DIRECT fatal (not via the sampler) when it trips,
      // so the restart cause is never suppressed.
      const breakerFatal = fatalMock.mock.calls.some(
        (c) => typeof c[1] === 'string' && /crash rate exceeded threshold/i.test(c[1] as string)
      );
      expect(breakerFatal).toBe(true);
    });
  });
});
