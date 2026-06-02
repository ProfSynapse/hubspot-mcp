/**
 * Log Sampler Unit Tests
 * Location: tests/log-sampler.test.ts
 *
 * Tests for createLogSampler() in src/utils/logger.ts — the dependency-free,
 * in-process token-bucket log sampler added by Change 1 / Lever B
 * (mcp-log-flood-fix-design.md §4.5).
 *
 * This is the fully-isolatable surface: createLogSampler is exported and pure
 * apart from its closure over Date.now() and a fake Pino logger. We drive it
 * with a fake clock (jest fake timers) so the rolling-second window and the
 * lazy summary-flush cadence are deterministic — no wall-clock, no flake.
 *
 * Covers (Task #16 §10 + auditor sampler focus):
 *  - Token-bucket cap: <= maxPerSec emissions per rolling second per key.
 *  - First-of-second always emits (a single isolated reject is never hidden).
 *  - Lazy summary-flush: emitted at the TOP of a call once per summaryMs per
 *    key, count reflects suppression accrued BEFORE the current line, then reset.
 *  - Per-key isolation (one key's bucket does not throttle another).
 *  - Env knobs LOG_SAMPLE_MAX_PER_SEC / LOG_SAMPLE_SUMMARY_MS and explicit
 *    option overrides.
 */

import { jest, describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import type { pino } from 'pino';
import { createLogSampler, createLogger } from '../src/utils/logger.js';

// ── Fake logger: records (level, obj, msg) per call ─────────────────────────

interface LoggedLine {
  level: string;
  obj: unknown;
  msg: string;
}

function makeFakeLogger() {
  const lines: LoggedLine[] = [];
  const make = (level: string) => (obj: unknown, msg: string) => {
    lines.push({ level, obj, msg });
  };
  const logger = {
    warn: make('warn'),
    error: make('error'),
    info: make('info'),
    debug: make('debug'),
    fatal: make('fatal'),
  } as unknown as pino.Logger;
  return { logger, lines };
}

// A fixed epoch so windowStart math is easy to reason about.
const T0 = 1_700_000_000_000;

describe('createLogSampler', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(T0);
    // Ensure env knobs do not leak between tests
    delete process.env.LOG_SAMPLE_MAX_PER_SEC;
    delete process.env.LOG_SAMPLE_SUMMARY_MS;
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  // ── Token-bucket cap within a rolling second ──────────────────────────────

  describe('per-second token-bucket cap', () => {
    it('emits at most maxPerSec lines per key in a single rolling second', () => {
      const { logger, lines } = makeFakeLogger();
      const sample = createLogSampler(logger, { maxPerSec: 5, summaryMs: 10000 });

      // Fire 20 within the same millisecond (no clock advance).
      for (let i = 0; i < 20; i++) {
        sample('session-not-found', 'warn', { i }, 'reject');
      }

      const emitted = lines.filter(l => l.msg === 'reject');
      expect(emitted).toHaveLength(5); // capped at maxPerSec
      // All emitted at the requested level.
      expect(emitted.every(l => l.level === 'warn')).toBe(true);
    });

    it('first hit of each fresh second always emits even after a saturated prior second', () => {
      const { logger, lines } = makeFakeLogger();
      const sample = createLogSampler(logger, { maxPerSec: 5, summaryMs: 10000 });

      // Saturate second 1.
      for (let i = 0; i < 20; i++) sample('k', 'warn', {}, 'reject');
      expect(lines.filter(l => l.msg === 'reject')).toHaveLength(5);

      // Advance a full second — window rolls; the very next call must emit.
      jest.advanceTimersByTime(1000);
      sample('k', 'warn', {}, 'reject');
      expect(lines.filter(l => l.msg === 'reject')).toHaveLength(6);
    });

    it('a single isolated rejection in a quiet window always logs', () => {
      const { logger, lines } = makeFakeLogger();
      const sample = createLogSampler(logger, { maxPerSec: 5 });

      sample('k', 'error', { only: true }, 'reject');
      const emitted = lines.filter(l => l.msg === 'reject');
      expect(emitted).toHaveLength(1);
      expect(emitted[0].level).toBe('error');
    });

    it('caps total output regardless of input rate across many seconds', () => {
      const { logger, lines } = makeFakeLogger();
      const sample = createLogSampler(logger, { maxPerSec: 5, summaryMs: 1_000_000 });

      // 10 rolling seconds, 100 attempts each = 1000 attempts.
      for (let sec = 0; sec < 10; sec++) {
        for (let i = 0; i < 100; i++) sample('k', 'warn', {}, 'reject');
        jest.advanceTimersByTime(1000);
      }

      // <= 5 per second * 10 seconds = 50 emitted reject lines, bounded.
      const emitted = lines.filter(l => l.msg === 'reject');
      expect(emitted.length).toBeLessThanOrEqual(50);
      expect(emitted.length).toBe(50);
    });
  });

  // ── Lazy summary flush ────────────────────────────────────────────────────

  describe('lazy summary flush', () => {
    it('does not emit a summary before summaryMs has elapsed', () => {
      const { logger, lines } = makeFakeLogger();
      const sample = createLogSampler(logger, { maxPerSec: 2, summaryMs: 10000 });

      // Suppress some (4 over cap of 2) within the first second.
      for (let i = 0; i < 6; i++) sample('k', 'warn', {}, 'reject');

      // Advance < summaryMs and fire again — still no summary line.
      jest.advanceTimersByTime(5000);
      sample('k', 'warn', {}, 'reject');

      const summaries = lines.filter(l => l.msg.startsWith('Suppressed'));
      expect(summaries).toHaveLength(0);
    });

    it('emits exactly one summary line per summaryMs with the correct suppressed count', () => {
      const { logger, lines } = makeFakeLogger();
      const sample = createLogSampler(logger, { maxPerSec: 2, summaryMs: 10000 });

      // Second 0: 6 attempts, cap 2 → 4 suppressed.
      for (let i = 0; i < 6; i++) sample('k', 'warn', {}, 'reject');
      expect(lines.filter(l => l.msg.startsWith('Suppressed'))).toHaveLength(0);

      // Cross the summaryMs boundary, then make one more call to trigger the
      // lazy flush (flush is evaluated at the TOP of a call — no timer).
      jest.advanceTimersByTime(10000);
      sample('k', 'warn', {}, 'reject');

      const summaries = lines.filter(l => l.msg.startsWith('Suppressed'));
      expect(summaries).toHaveLength(1);
      // Count reflects suppression accrued BEFORE this triggering line (= 4).
      expect((summaries[0].obj as { suppressed: number }).suppressed).toBe(4);
      expect((summaries[0].obj as { key: string }).key).toBe('k');
      expect((summaries[0].obj as { windowMs: number }).windowMs).toBe(10000);
      expect(summaries[0].level).toBe('warn'); // same level as the sampled lines
    });

    it('resets the suppressed counter after a flush (no double-counting)', () => {
      const { logger, lines } = makeFakeLogger();
      const sample = createLogSampler(logger, { maxPerSec: 1, summaryMs: 10000 });

      // Window A: 5 attempts, cap 1 → 4 suppressed.
      for (let i = 0; i < 5; i++) sample('k', 'warn', {}, 'reject');

      // Flush window A.
      jest.advanceTimersByTime(10000);
      sample('k', 'warn', {}, 'reject'); // triggers flush of the 4

      // Window B: 3 more attempts, cap 1 → 2 suppressed (this second already
      // used its 1 emission on the trigger line above).
      sample('k', 'warn', {}, 'reject');
      sample('k', 'warn', {}, 'reject');

      // Flush window B.
      jest.advanceTimersByTime(10000);
      sample('k', 'warn', {}, 'reject');

      const summaries = lines.filter(l => l.msg.startsWith('Suppressed'));
      expect(summaries).toHaveLength(2);
      expect((summaries[0].obj as { suppressed: number }).suppressed).toBe(4);
      // Second summary must NOT re-include the first window's 4.
      expect((summaries[1].obj as { suppressed: number }).suppressed).toBe(2);
    });

    it('emits no summary when nothing was ever suppressed', () => {
      const { logger, lines } = makeFakeLogger();
      const sample = createLogSampler(logger, { maxPerSec: 5, summaryMs: 1000 });

      // Stay under the cap, advancing well past summaryMs.
      sample('k', 'warn', {}, 'reject');
      jest.advanceTimersByTime(5000);
      sample('k', 'warn', {}, 'reject');

      expect(lines.filter(l => l.msg.startsWith('Suppressed'))).toHaveLength(0);
    });
  });

  // ── Per-key isolation ─────────────────────────────────────────────────────

  describe('per-key isolation', () => {
    it('each key gets its own independent bucket', () => {
      const { logger, lines } = makeFakeLogger();
      const sample = createLogSampler(logger, { maxPerSec: 2, summaryMs: 100000 });

      // Saturate key A (cap 2).
      for (let i = 0; i < 10; i++) sample('A', 'warn', {}, 'rejectA');
      // Key B should still have a full bucket.
      for (let i = 0; i < 10; i++) sample('B', 'error', {}, 'rejectB');

      expect(lines.filter(l => l.msg === 'rejectA')).toHaveLength(2);
      expect(lines.filter(l => l.msg === 'rejectB')).toHaveLength(2);
    });
  });

  // ── Config knobs ──────────────────────────────────────────────────────────

  describe('config knobs', () => {
    it('explicit options override env vars', () => {
      process.env.LOG_SAMPLE_MAX_PER_SEC = '99';
      const { logger, lines } = makeFakeLogger();
      const sample = createLogSampler(logger, { maxPerSec: 3 }); // option wins

      for (let i = 0; i < 10; i++) sample('k', 'warn', {}, 'reject');
      expect(lines.filter(l => l.msg === 'reject')).toHaveLength(3);
    });

    it('reads LOG_SAMPLE_MAX_PER_SEC from env when no option given', () => {
      process.env.LOG_SAMPLE_MAX_PER_SEC = '2';
      const { logger, lines } = makeFakeLogger();
      const sample = createLogSampler(logger);

      for (let i = 0; i < 10; i++) sample('k', 'warn', {}, 'reject');
      expect(lines.filter(l => l.msg === 'reject')).toHaveLength(2);
    });

    it('reads LOG_SAMPLE_SUMMARY_MS from env when no option given', () => {
      process.env.LOG_SAMPLE_MAX_PER_SEC = '1';
      process.env.LOG_SAMPLE_SUMMARY_MS = '5000';
      const { logger, lines } = makeFakeLogger();
      const sample = createLogSampler(logger);

      // 3 attempts, cap 1 → 2 suppressed.
      for (let i = 0; i < 3; i++) sample('k', 'warn', {}, 'reject');

      // Just under env summaryMs (5000): no flush yet.
      jest.advanceTimersByTime(4000);
      sample('k', 'warn', {}, 'reject');
      expect(lines.filter(l => l.msg.startsWith('Suppressed'))).toHaveLength(0);

      // Cross 5000 from the original window start: flush.
      jest.advanceTimersByTime(2000); // total 6000 since first call
      sample('k', 'warn', {}, 'reject');
      expect(lines.filter(l => l.msg.startsWith('Suppressed'))).toHaveLength(1);
    });

    it('falls back to defaults (5/sec) for non-numeric env values', () => {
      process.env.LOG_SAMPLE_MAX_PER_SEC = 'not-a-number';
      const { logger, lines } = makeFakeLogger();
      const sample = createLogSampler(logger);

      for (let i = 0; i < 10; i++) sample('k', 'warn', {}, 'reject');
      // Number('not-a-number') is NaN → falsy → default 5.
      expect(lines.filter(l => l.msg === 'reject')).toHaveLength(5);
    });
  });
});

// ── T1 (Lever A): the production debug→info level guard ─────────────────────
//
// Change 1 / Lever A demotes the ~12 happy-path lifecycle lines to logger.debug.
// Those become FREE in production only because the prod effective level is
// 'info' — so debug is below threshold and suppressed. This is the mechanism
// that drives lifecycle info-lines to ZERO per cycle in prod (design §4.2/§4.4).
// We assert the guard directly (no Pino destination capture needed): in prod,
// a logger configured at 'info' (and even one mis-configured to 'debug', which
// the guard RAISES to 'info') does not enable debug; in development it does.

describe('T1 — production log-level guard (Lever A suppresses lifecycle debug)', () => {
  it('production logger at info level does NOT enable debug (lifecycle lines suppressed)', () => {
    const logger = createLogger({
      level: 'info',
      environment: 'production',
      serviceName: 'hubspot-mcp-sdk',
      version: '0.1.0',
    });
    expect(logger.isLevelEnabled('debug')).toBe(false);
    expect(logger.isLevelEnabled('info')).toBe(true);
  });

  it('production RAISES a mis-set debug level to info (guard prevents re-flooding prod)', () => {
    const logger = createLogger({
      level: 'debug', // someone accidentally ships debug to prod
      environment: 'production',
      serviceName: 'hubspot-mcp-sdk',
      version: '0.1.0',
    });
    // Guard at logger.ts:53-54 raises debug→info in prod.
    expect(logger.level).toBe('info');
    expect(logger.isLevelEnabled('debug')).toBe(false);
  });

  it('development logger keeps debug visible (lifecycle lines available for debugging)', () => {
    const logger = createLogger({
      level: 'debug',
      environment: 'development',
      serviceName: 'hubspot-mcp-sdk',
      version: '0.1.0',
    });
    expect(logger.isLevelEnabled('debug')).toBe(true);
  });
});
