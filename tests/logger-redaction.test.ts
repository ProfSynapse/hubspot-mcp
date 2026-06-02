/**
 * Logger Redaction Tests — M3 Bearer-token scrub (security S5 remediation)
 * Location: tests/logger-redaction.test.ts
 *
 * Pins the path-aware redact censor that the M3 pre-merge remediation added to
 * createLogger() in src/utils/logger.ts. The censor guarantees an error object
 * carrying a credential cannot leak the secret into the logs:
 *   1. err.message / err.stack are free-text we keep readable, so the censor
 *      scrubs ONLY inline `Bearer <token>` material → `Bearer [REDACTED]`.
 *   2. err.config.headers.authorization / Authorization (an attached auth-header
 *      object, e.g. from an Axios/HubSpot client error) → wholesale `[REDACTED]`.
 * The `err` serializer (pino.stdSerializers.err) that flattens an Error under the
 * `err` key so those redact paths can match is installed ONLY in the production
 * config branch — so these tests build the logger with environment:'production'.
 *
 * ── Why mock `pino` instead of capturing stdout ─────────────────────────────
 * createLogger() calls `pino(pinoConfig)` with no destination, so it writes to
 * fd 1 via sonic-boom. sonic-boom's FIRST write through a fresh destination is
 * buffered/flushed on a later tick and does NOT reliably pass through a
 * process.stdout.write spy — making any stdout-capture assertion flaky (it
 * passed in isolation but failed the first M3 case under full-suite timing).
 * Instead we mock the `pino` module so that when createLogger calls
 * `pino(pinoConfig)`, we route the SAME real pinoConfig (carrying the real M3
 * censor + serializers createLogger built) into a REAL pino logger writing to a
 * synchronous in-memory sink we own. This exercises the real redact engine
 * deterministically — zero wall-clock, zero flake — without touching src/.
 */

import { jest, describe, it, expect, beforeEach } from '@jest/globals';
import { pino as realPino } from 'pino';

// Synchronous in-memory capture sink, swapped per test via beforeEach.
let captured: string[] = [];

// Mock `pino`: keep every real static (stdSerializers, stdTimeFunctions, …) so
// createLogger's config references still resolve, but make the call signature
// `pino(cfg)` construct a REAL logger writing to our synchronous sink instead
// of fd 1. cfg still carries the real M3 redact censor + serializers.
jest.unstable_mockModule('pino', () => {
  const sink = { write: (s: string) => { captured.push(s); return true; } };
  const mockedPino = ((cfg: object) =>
    realPino(cfg as Parameters<typeof realPino>[0], sink as never)) as typeof realPino;
  Object.assign(mockedPino, realPino); // stdSerializers, stdTimeFunctions, symbols, …
  return { pino: mockedPino, default: mockedPino };
});

// Import AFTER the mock is registered (unstable_mockModule + dynamic import).
const { createLogger } = await import('../src/utils/logger.js');

const SECRET = 'sk-secret123-DO-NOT-LEAK';

function prodLogger() {
  return createLogger({
    level: 'info',
    environment: 'production',
    serviceName: 'hubspot-mcp-sdk',
    version: '0.1.0',
  });
}

function emit(errObj: object, msg: string): string {
  captured = [];
  prodLogger().error({ err: errObj }, msg);
  return captured.join('');
}

describe('M3 — Bearer-token scrub redaction in error logs (prod)', () => {
  beforeEach(() => {
    captured = [];
  });

  it('scrubs an inline `Bearer <token>` from err.message / err.stack (secret absent, structure kept)', () => {
    const err = new Error(`Request to HubSpot failed: Authorization: Bearer ${SECRET}`);
    const out = emit(err, 'Recoverable uncaught error — continuing');

    // Security-critical: the secret string never survives anywhere in the line.
    expect(out).not.toContain(SECRET);
    // The Bearer marker is scrubbed to the placeholder…
    expect(out).toContain('Bearer [REDACTED]');
    // …while the surrounding non-secret message structure is preserved (the
    // scrub is surgical, so the log stays useful for debugging).
    expect(out).toContain('Request to HubSpot failed');
    expect(out).toContain('Recoverable uncaught error');
  });

  it('redacts an attached auth header (err.config.headers.Authorization) wholesale', () => {
    // Axios/HubSpot-client-style error that attaches outbound request config,
    // including the Authorization header bearing the token.
    const err = Object.assign(new Error('socket hang up'), {
      config: { headers: { Authorization: `Bearer ${SECRET}` } },
    });
    const out = emit(err, 'Transport error occurred');

    expect(out).not.toContain(SECRET);
    expect(out).toContain('[REDACTED]');
    expect(out).toContain('socket hang up'); // benign part preserved
  });

  it('redacts a lowercase err.config.headers.authorization header too', () => {
    const err = Object.assign(new Error('ETIMEDOUT'), {
      config: { headers: { authorization: `Bearer ${SECRET}` } },
    });
    const out = emit(err, 'Transport error occurred');

    expect(out).not.toContain(SECRET);
    expect(out).toContain('[REDACTED]');
  });

  it('control: a benign error with no token is logged verbatim (scrub is targeted, not blanket)', () => {
    const err = new Error('ECONNRESET: connection reset by peer');
    const out = emit(err, 'Recoverable uncaught error — continuing');

    // No false redaction: an ordinary error message passes through untouched,
    // proving the censor only fires on `Bearer <token>` material rather than
    // blanket-redacting every error string.
    expect(out).toContain('ECONNRESET: connection reset by peer');
    expect(out).not.toContain('Bearer [REDACTED]');
    expect(out).not.toContain('[REDACTED]');
  });
});
