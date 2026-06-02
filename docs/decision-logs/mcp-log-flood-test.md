# Decision Log — mcp-log-flood (TEST phase)

**Feature/Incident:** `mcp-log-flood`
**Phase:** Test
**Author:** PACT Test Engineer (`test-engineer`)
**Date:** 2026-06-02
**Worktree:** `/mnt/f/Code/hubspot-mcp/.worktrees/fix-mcp-log-flood` (branch `fix-mcp-log-flood`)
**Tested commit:** HEAD `353180d` (`98fa604` fix + `353180d` handleUncaught try/catch hardening)
**Upstream:** design `docs/architecture/mcp-log-flood-fix-design.md` §10 (T1–T9)

---

## 1. Scope

Implement and run the §10 T1–T9 test scenarios against the committed defense-in-depth
fix. Acceptance gate (lead-confirmed): **zero NEW test failures + zero suite-identity
drift** vs the pre-existing baseline — NOT all-green (the repo has a known pre-existing
jest/ESM config defect, out of scope for this fix).

## 2. Baseline (pre-existing, NOT a regression)

Measured against HEAD `353180d`, byte-stable across runs:

- **37 failed / 131 passed / 168 total; 6 failed suites / 4 passed.**
- The 6 failing suites are all the pre-existing jest/ESM defect
  (`jest`/`require`/`module is not defined`), independent of this change:
  `contacts-associations.test.ts`, `notes.service.test.ts`, `Notes/run-tests.js`,
  `association-enrichment-engine.test.ts`, `hubspot-client-associations.test.ts`,
  `tests/http-server.test.ts`.

## 3. Test artifacts

| File | Status | Covers |
|------|--------|--------|
| `tests/log-sampler.test.ts` | NEW | T1 (sampler bound + prod debug→info guard), sampler focus area |
| `tests/crash-hardening.test.ts` | NEW | T4, T4b, T5 (isFatalError classifier, recoverable path, circuit breaker, 353180d try/catch) |
| `tests/session-manager-sdk.test.ts` | EXTENDED | T8 (cleanup re-entrancy guard), T9 (heartbeat non-write, pre-existing) |
| `tests/http-server-sdk.test.ts` | EXTENDED | T2 (404/-32001 vs 400/-32000 split), T3 (churn-doesn't-wedge), T6 (SIGTERM/SIGINT listeners), T7 (per-session McpServer, pre-existing) |

## 4. Scenario coverage map

| ID | Scenario | Where | Notes |
|----|----------|-------|-------|
| T1 | Lifecycle info-lines = 0 in prod + sampler bounds reject volume | `log-sampler.test.ts` | Prod `debug→info` guard asserted via `isLevelEnabled`; sampler cap proven (≤ maxPerSec/sec/key, bounded regardless of input rate). |
| T2 | 404/-32001 unknown-record vs 400/-32000 header-absent split | `http-server-sdk.test.ts` | Both paths exercised; distinct-code assertion; `error.data.action==='reinitialize'` only on 404. |
| T3 | Churn-doesn't-wedge | `http-server-sdk.test.ts` | 50 open/terminate cycles, interleaved `/health` polls stay 200. Logic-level (SDK mocked); production-scale target is the design's acceptance number. |
| T4 | Recoverable uncaught continues; circuit breaker trips at >25/60s | `crash-hardening.test.ts` | Recoverable → `logger.error` (sampled), not fatal; breaker burst → direct (non-sampled) fatal log. |
| T4b | handleUncaught body throws → catch fires `process.exit(1)` once, no recursion | `crash-hardening.test.ts` | `logger.fatal` made to throw; asserts single `exit(1)`, `console.error` fired, `fatal` called once (no re-entry). |
| T5 | Fatal classification still exits | `crash-hardening.test.ts` | EADDRINUSE/EACCES/EADDRNOTAVAIL + heap-OOM (RangeError + regex) → fatal log; ECONNRESET boundary → recoverable. |
| T6 | SIGTERM graceful shutdown unchanged (C2) | `http-server-sdk.test.ts` | Structural: SIGTERM/SIGINT/uncaught listeners all registered (cannot send real SIGTERM without killing the worker). |
| T7 | Per-session McpServer not regressed (C1) | `http-server-sdk.test.ts` | Pre-existing tests: distinct session IDs, per-session McpServer instances, per-session `connect`/`registerAllTools`. |
| T8 | Cleanup dedupe + re-entrancy guard (H3) | `session-manager-sdk.test.ts` | Gated `closeSession` proves a second concurrent `cleanupStaleSessions` early-returns (guard); guard resets after a pass. |
| T9 | Heartbeat `lastActivity` non-write (C3) | `session-manager-sdk.test.ts` | Pre-existing tests: heartbeat at 30s does not refresh `lastActivity`. |

## 5. Testability decisions (key DECISIONS)

- **DECISION — assert classification via synchronous log observables, not async `process.exit`.**
  `isFatalError`/`handleUncaught` are module-scope closures (not exported). The fatal branch
  routes into `shutdown()` → `server.close(cb)` → `process.exit`, which is **async** and
  closes the shared listening socket, leaking exit calls across tests. T5 therefore asserts on
  the synchronous, side-effect-free `logger.fatal('Fatal uncaught error …')` (fatal) vs the
  sampled `logger.error('Recoverable uncaught error …')` (recoverable), driven through the REAL
  registered `process.on('uncaughtException'|'unhandledRejection')` surface. `process.exit` is
  spied to a no-op for the whole worker lifetime (not restored in `afterAll`) so leaked async
  shutdown exits land harmlessly. The one synchronous-exit path — the 353180d catch branch
  (`process.exit(1)` directly, not via `shutdown`) — IS asserted on `exit` directly (T4b).
- **DECISION — real `createLogSampler`, mocked `createLogger`, in crash-hardening.**
  So the recoverable path actually routes through a token bucket; the sampler is made permissive
  (`LOG_SAMPLE_MAX_PER_SEC=1000`) so recoverable `error` lines are observable, not swallowed.
- **DECISION — sampler tested in isolation with fake timers.**
  `createLogSampler` is pure apart from `Date.now()`; fake timers make the rolling-second window
  and lazy summary-flush cadence deterministic (zero wall-clock, zero flake).
- **DECISION — T8 re-entrancy proven by gating `closeSession` mid-pass.**
  `mcpServer.close` returns a controlled never-resolving promise so the first cleanup suspends
  inside `closeSession`; a second `cleanupStaleSessions()` call must early-return (guard), proven
  by `eventStore.cleanupStream` call count staying at 1.

## 6. Counter-test-by-revert (coupling evidence)

- **Technique:** surgical in-place edit of the Change-3 response (404/-32001 → 400/-32000,
  drop `error.data`), run T2 scope, then `git checkout -- src/http-server-sdk.ts` (atomic restore;
  `git diff --quiet` exits 0).
- **Result:** `{2 fail, 1 pass}` — the two T2 tests coupled to the 404 fix
  (`unknown-record → 404/-32001`, `distinct-codes`) fail; the header-absent 400 test correctly
  stays green (it was always 400). Confirms the T2 tests are coupled to Change 3, not
  independently-passing assertions.

## 7. Verdict

```
Risk Tier: HIGH (crash-hardening classifier/circuit-breaker + sampler token-bucket); STANDARD elsewhere
Signal: GREEN
Coverage: T1–T9 all covered (+ T4b). Full suite: 167 passed / 37 failed (baseline) / 204 total.
Uncertainty Coverage: 1 of 1 HIGH area tested (handleUncaught/isFatalError reachability — resolved via real-surface emit + synchronous-observable assertions)
Findings: No new failures, no suite-identity drift. 6 pre-existing jest/ESM failing suites unchanged (out of scope).
```

## 8. Notes / follow-ups (non-blocking)

- `MaxListenersExceededWarning` (11 `close` listeners on the Server) appears in
  `crash-hardening.test.ts` because each fatal-class test invokes the real `shutdown()` which
  registers a `server.close` listener. It is a benign test-only warning (no production impact and
  no test failure); could be quieted by stubbing `shutdown`, but `shutdown` is a module closure and
  stubbing it would reduce the fidelity of the real-surface assertions. Left as-is.
- T3/T6 are logic-/contract-level under the mocked SDK; the production-scale flood-proofing number
  (lines/sec under a real reconnect storm) is the design's §4.6 acceptance target and is best
  validated by the team-lead's post-deploy empirical check (design §6.3).
