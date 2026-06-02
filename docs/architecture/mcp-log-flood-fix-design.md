# ARCHITECT: MCP Log-Flood / Session-Churn Defense-in-Depth Fix Design

**Feature/Incident:** `mcp-log-flood`
**Author:** PACT Architect (`architect`)
**Date:** 2026-06-02
**Phase:** Architect (design only — no application code changed in this phase)
**Worktree:** `/mnt/f/Code/hubspot-mcp/.worktrees/fix-mcp-log-flood` (branch `fix-mcp-log-flood`)
**Upstream:** PREPARE doc `docs/preparation/mcp-log-flood-investigation.md` (§1–§10 + Consult Addendum A1–A6)
**Production entry point:** `src/http-server-sdk.ts` (NOT legacy `src/http-server.ts`)

> **Convention:** **FACT** = confirmed by reading code in this worktree. **DECISION** = an architectural choice this doc makes. **CONSTRAINT** = a non-negotiable boundary the CODE phase must honor. Every code reference carries a `file:line`.

---

## 1. Executive Summary

The Railway MCP server intermittently wedges (every HTTP request, including `GET /health`, hangs) preceded by a tight repeating `Transport closed` / `Session closed and removed` log pair and a `Railway rate limit of 500 logs/sec reached … Messages dropped: 11218` line (~May 19 2026).

PREPARE established (code-confirmed) that **the log flood is a symptom of session churn**, not the cause: the `onclose` log pair fires *only* from `transport.close()`, which the SDK invokes on a client `DELETE` or an app-initiated close — **never** on ordinary POST/SSE traffic (`http-server-sdk.ts:280-285`; SDK `streamableHttp.js`). So a high-rate flood means sessions are genuinely being *terminated* in a loop. Because the May 19 logs are rotated and unrecoverable, no single hypothesis can be isolated, so this design is **defense-in-depth** across the three live hypotheses:

- **H1 (HIGH)** — client reconnect/teardown loop driven by session-affinity loss (in-memory session `Map`, multi-replica/restart invalidates IDs → client gets 400/404 → re-initialize storm).
- **H2 (MED-HIGH)** — crash-restart loop (unconditional `process.exit` on `uncaughtException`/`unhandledRejection` + Railway `ON_FAILURE`/max-10).
- **H3 (LOW-MED)** — duplicate 60 s cleanup `setInterval` with no re-entrancy guard.

This design specifies **five coordinated changes** plus a **replica/Redis recommendation**, scoped to be the *smallest* change that achieves defense-in-depth. It does **not** introduce new infrastructure (no Redis, no new logging framework) and it **does not regress commit `17283b1`** (per-session `McpServer` + per-session transport).

### 1.1 Change-at-a-glance

| # | Change | Hypothesis addressed | Files | Risk |
|---|--------|----------------------|-------|------|
| 1 | Log discipline: demote lifecycle `info`→`debug`; sample burst-prone reject lines | Flood symptom (all H) | `http-server-sdk.ts`, `session-manager-sdk.ts`, `utils/logger.ts` | Low |
| 2 | Crash hardening: classify fatal vs recoverable; stop unconditional exit | H2 | `http-server-sdk.ts` | Med |
| 3 | Session-not-found grace: one clean re-init signal, sampled log | H1 | `http-server-sdk.ts` | Low |
| 4 | Cleanup dedupe: one interval + re-entrancy guard | H3 | `http-server-sdk.ts`, `session-manager-sdk.ts` | Low |
| 5 | Replica/Redis recommendation: single replica + autoscaling off (config) | H1 (structural) | `railway.json` + Railway dashboard | Low |

---

## 2. Goals, Non-Goals, and Constraints

### 2.1 Goals

1. A reconnect/crash burst can no longer trip Railway's 500 logs/sec cap (flood-proofing).
2. A recoverable churn error no longer escalates into a `process.exit` → restart loop.
3. A client that loses its session re-initializes **exactly once**, not in a loop.
4. The duplicate cleanup interval and its re-entrancy hazard are removed.
5. The structural driver of H1 (session affinity) has a clear, documented operational fix.

### 2.2 Non-Goals (explicitly out of scope for this fix)

- **Redis / shared session store.** Scoped OUT — see §8. (A live `StreamableHTTPServerTransport` + `McpServer` cannot be serialized/migrated across processes; Redis is a separate, larger effort.)
- **Reworking the per-session tool registration cost.** PREPARE §4 flagged that `createSessionMCPServer` re-runs `registerAllTools` per session. This is *deliberate* (`17283b1`) and **must not be reverted** (§2.3). Making it cheaper is a possible future optimization, not part of this fix.
- **Changing the healthcheck path.** `/health` is correct and decoupled from `/mcp` (`railway.json:11`); no change.
- **New logging framework or Pino transport.** Explicitly excluded (lead directive) — keep Pino default async stdout writer.

### 2.3 CONSTRAINTS (the CODE phase MUST honor)

- **C1 — Do NOT regress `17283b1`.** Each session keeps its **own** `McpServer` (`createSessionMCPServer`, `http-server-sdk.ts:138-163`) and its **own** transport. `McpServer.connect()` replaces `_transport` (SDK design), so a shared/global `McpServer` would make older sessions lose their response path and hang. `createSessionMCPServer` re-running `registerAllTools` per session is intentional. (Verified intact in PREPARE Addendum A3.)
- **C2 — Preserve SIGTERM graceful shutdown** (`http-server-sdk.ts:496-506`, commit `1600e6a`) and the `shutdown()` drain path (`:509-542`). Change 2 must not weaken intentional shutdown; it only changes the *unhandled-error* path.
- **C3 — Preserve the heartbeat `lastActivity` non-write** (`session-manager-sdk.ts:127-143`, the original zombie-leak fix). Do not reintroduce `lastActivity` writes in `sendHeartbeat`. (Verified intact in PREPARE Addendum A3.)
- **C4 — No new runtime dependencies.** No `redis`/`ioredis`, no pino transport package. The log sampler is a small in-process helper.

---

## 3. Component Context (where the changes land)

```
                          Railway replica (Node process)
   ┌──────────────────────────────────────────────────────────────────────┐
   │  Express app  (http-server-sdk.ts)                                     │
   │   ├─ POST /mcp  handleMCPPost   ──┐  (init → create session)           │
   │   ├─ GET  /mcp  handleMCPGet      │  ┌─────────────────────────────┐   │
   │   ├─ DELETE /mcp handleMCPDelete ─┼─▶│ SessionManager (in-mem Map) │   │
   │   └─ GET  /health                 │  │  createSession/getSession   │   │
   │                                   │  │  closeSession/cleanupStale  │   │
   │   per-session McpServer  ◀────────┘  │  ONE cleanup interval (NEW) │   │
   │   per-session transport              └─────────────────────────────┘   │
   │                                                                        │
   │  Pino logger (default async stdout)   ◀── log discipline + sampler     │
   │  process.on('uncaughtException'/'unhandledRejection') ◀── crash gate   │
   └──────────────────────────────────────────────────────────────────────┘
              │  stdout (fd 1)                         ▲ SIGTERM (graceful, unchanged)
              ▼                                        │
        Railway log ingest (500 logs/sec/replica cap) │
```

The five changes touch four files. None changes the session data model, the transport wiring, or the per-session `McpServer` lifecycle (C1).

---

## 4. Change 1 — Log Discipline (deliverable 1)

### 4.1 Principle

Two-lever approach (lead-confirmed):

- **Lever A (primary, free):** demote the happy-path lifecycle `logger.info` lines to `logger.debug`. In production `LOG_LEVEL=info` and the logger *additionally* forces `debug→info` is **not** applied to suppress — re-reading `utils/logger.ts:53-54`, production *raises* a configured `debug` to `info`. **This matters and changes the design — see §4.4.** Net effect we want: lifecycle lines must be **suppressed in prod**, which requires them to be below the effective prod level. See §4.4 for the exact mechanism.
- **Lever B (targeted):** for the **burst-prone reject/error lines** that must stay at `warn`/`error` (they carry real signal), gate them behind a lightweight **in-process token-bucket sampler** so a reconnect storm logs a bounded number per second plus a periodic "+N suppressed" summary, rather than one line per rejected attempt.

> **Why Lever B is required and not optional (lead's CRITICAL addition):** under H1, *every* reconnect attempt hits a rejection path and logs a line. PREPARE §3.2 + Addendum A2 enumerate these. The existing HTTP rate limiter does **not** protect against this: `createRateLimit(...)` is configured with `skipFailedRequests: true` (`http-server-sdk.ts:67`, `security.ts:37`), so rejected/failed requests are **not** counted or throttled — the reconnect storm sails through the HTTP limiter and floods the logs. The log sampler is therefore the only thing standing between a reconnect burst and the 500/sec cap on the *error* path.

### 4.2 Lifecycle lines to demote `info` → `debug` (Lever A)

Happy-path, fires every session cycle; carries no signal once the system is healthy. Enumerated by `file:line`:

| # | Site | Current | Target | Message |
|---|------|---------|--------|---------|
| 1 | `http-server-sdk.ts:199` | `info` | `debug` | `MCP POST request received` |
| 2 | `http-server-sdk.ts:265` | `info` | `debug` | `Creating new session for initialization request` |
| 3 | `http-server-sdk.ts:275` | `info` | `debug` | `Transport session initialized` |
| 4 | `http-server-sdk.ts:304` | `info` | `debug` | `MCP server connected to new transport` |
| 5 | `http-server-sdk.ts:317` | `info` | `debug` | `Session created and activated successfully` |
| 6 | `http-server-sdk.ts:365` | `info` | `debug` | `SSE connection request` |
| 7 | `http-server-sdk.ts:382` | `info` | `debug` | `SSE stream established` |
| 8 | `http-server-sdk.ts:370` | `info` | `debug` | `SSE connection closed` |
| 9 | `http-server-sdk.ts:282` | `info` | `debug` | `Transport closed, cleaning up session` |
| 10 | `http-server-sdk.ts:411` | `info` | `debug` | `Session termination request` |
| 11 | `http-server-sdk.ts:416` | `info` | `debug` | `Session termination handled by transport` |
| 12 | `session-manager-sdk.ts:70` | `info` | `debug` | `Session created` |
| 13 | `session-manager-sdk.ts:95` | `info` | `debug` | `Closing session` |
| 14 | `session-manager-sdk.ts:123` | `info` | `debug` | `Session closed and removed` |

**Net effect:** the ~10–12 `info` lines per cycle drop to **zero** at prod level. The two flooding pairs the team-lead observed (`#9`+`#14`, and the DELETE pair `#10`+`#11`) are in this set.

### 4.3 Lines that STAY (with rationale)

| Site | Level | Keep because |
|------|-------|--------------|
| `http-server-sdk.ts:93,102,112,123` | `info` | One-time **startup** singleton init — fires once per process, not per cycle. Real signal. |
| `http-server-sdk.ts:488-492` | `info` | One-time **boot** banner. Its *recurrence* is a key H2 discriminator (Addendum A4) — must stay visible. |
| `http-server-sdk.ts:497,510,521,532` | `info` | **Shutdown** path — low-frequency, high-signal. |
| `http-server-sdk.ts:253` | `warn` → **sampled** | Session-capacity rejection — burst-prone under load. Sampler (§4.5). |
| `http-server-sdk.ts:216,219` | `warn` → **sampled** | Session-not-active / not-found — **the H1 reconnect-storm reject lines**. Sampler (§4.5, §6). |
| `http-server-sdk.ts:237` | `error` → **sampled** | Invalid MCP request (non-init, no session) — burst-prone. Sampler. |
| `http-server-sdk.ts:289` | `error` → **sampled** | Transport error — can burst during churn. Sampler. |
| `http-server-sdk.ts:325,331` | `error` | Top-level request error — keep, but covered by sampler if it bursts. |
| `http-server-sdk.ts:549,554` | `fatal` | Uncaught exception / unhandled rejection — see Change 2; keep but classify. |
| `session-manager-sdk.ts:158` | `info` | `Cleaning up stale sessions` — 60 s cadence, low-rate, real signal. Keep `info`. |
| `session-manager-sdk.ts:51` | `warn` | `Replacing existing session` — rare, real signal. Keep. |

### 4.4 The prod-level mechanism (correcting an easy mis-read)

`utils/logger.ts:53-54`:
```js
if (config.environment === 'production') {
  pinoConfig.level = config.level === 'debug' ? 'info' : config.level;
```
This means: if someone sets `LOG_LEVEL=debug` in prod, it is *raised* to `info` (a guard against accidentally shipping debug verbosity). With `LOG_LEVEL=info` (the actual prod value, `railway.json:19`), the effective prod level is **`info`**. Therefore **`logger.debug(...)` lines are suppressed in production** — which is exactly what we want for the demoted lifecycle lines (Lever A).

- **DECISION:** Keep the existing prod-level guard as-is. Demoting lifecycle lines to `debug` makes them free in prod (suppressed) while remaining available in `staging` (`LOG_LEVEL=debug`, `railway.json:44`) and local dev for debugging. **No change to `logger.ts` level logic is required for Lever A.**
- **CONSTRAINT:** Do not change `LOG_LEVEL` to `debug` in prod, and do not weaken the `debug→info` guard — both would re-flood prod.

### 4.5 Lever B — the log sampler (the only addition to `logger.ts`)

A small, dependency-free helper. Token-bucket per logical "log key", emitting at most `N` lines/sec/key and a periodic suppression summary.

- **DECISION — placement:** add a `createLogSampler()` (or `sampledLog(logger, key, level, obj, msg)`) helper in `src/utils/logger.ts`, exported alongside `createLogger`. It wraps an existing Pino logger; it is **not** a new logger or transport (honors C4 and the lead's "no heavy framework change").
- **DECISION — semantics:**
  - Keyed by a stable string. Full key set: `'session-not-found'` (`:219`), `'session-not-active'` (`:216`), `'invalid-mcp-request'` (`:237`), `'session-capacity'` (`:253`), `'transport-error'` (`:289`), and `'uncaught-recoverable'` (the recoverable-uncaught branch of Change 2 — §5.3). All six route at `'warn'` or `'error'` only; the sampler `level` parameter is typed as the union `'warn' | 'error'` so an accidental `info`/`debug`/`fatal` sample is a compile error.
  - **First-in-second always emits:** because `count` starts at 0 each fresh rolling second, the first hit in any second always logs — a single rejection is never hidden. (No separate "no-traffic-for-N-ms quiet-period" tracker; the per-second reset is the whole mechanism.)
  - **Lazy summary flush (no timer):** evaluate the summary-flush check at the TOP of each `sample()` call — do **not** use a `setInterval`. A background timer here would be a new uncleared handle, i.e. the exact H3-class orphan-interval defect Change 4 removes; adding one in the logger would be self-contradictory. The summary line is emitted **unconditionally** (directly via `logger[level]`, not routed back through the sampler — it is already bounded to ≤1 per `summaryMs` per key).
  - Per key: allow up to `SAMPLE_MAX_PER_SEC` (default **5**) emissions per rolling second.
  - When throttled, increment a per-key suppressed counter; once per `SAMPLE_SUMMARY_MS` (default **10 000 ms**) emit a single summary line at the same level: `{ key, suppressed: <count>, windowMs } "Suppressed N repeated <key> log lines"`. Reset the counter.
  - The **first** occurrence in a quiet period always logs (so a single rejection is never hidden).
- **Why token-bucket and not "log every Nth":** under a true storm, "every Nth" still scales linearly with attempt rate (1000 rejects/sec at N=100 → 10 lines/sec, fine; at N=10 → 100 lines/sec, not fine). A per-second cap bounds output **regardless** of input rate, which is the property we need to stay under 500/sec across *all* keys combined. With 6 keys × 5/sec = 30 lines/sec worst case from sampled lines (plus the rare unconditional summary lines, ≤1 per 10 s per key), the cap is never threatened.
- **Config knobs** (read once at startup, env-overridable, with safe defaults so no config change is required to deploy):
  - `LOG_SAMPLE_MAX_PER_SEC` (default 5)
  - `LOG_SAMPLE_SUMMARY_MS` (default 10000)

### 4.6 Worked numbers (acceptance target for TEST)

- **Before:** ~12 `info` lines/cycle. A 50 cycles/sec reconnect loop ⇒ ~600 lines/sec ⇒ trips the 500/sec cap. Reject lines (`warn`/`error`) add on top, 1 per attempt.
- **After:** lifecycle lines = 0 in prod (suppressed). Reject lines capped at ~5/sec/key. Even at 1000 reconnect attempts/sec, total log output stays well under 50 lines/sec. **The flood is structurally impossible to reach the cap from churn alone.** (See §9 test scenario T1.)

---

## 5. Change 2 — Crash Hardening (deliverable 2, H2)

### 5.1 Current behavior (FACT)

`http-server-sdk.ts:548-556`:
```js
process.on('uncaughtException', (error) => {
  logger.fatal({ error }, 'Uncaught exception');
  shutdown('uncaughtException');     // → process.exit
});
process.on('unhandledRejection', (reason, promise) => {
  logger.fatal({ reason, promise }, 'Unhandled rejection');
  shutdown('unhandledRejection');    // → process.exit
});
```
`shutdown()` (`:509-542`) closes all sessions and calls `process.exit(0|1)`. Combined with Railway `restartPolicyType: ON_FAILURE`, `restartPolicyMaxRetries: 10` (`railway.json:9-10`), an error that recurs during churn manufactures a **bounded restart loop** ending in **persistent unreachability** after 10 failures.

### 5.2 The hazard

Node best practice says an `uncaughtException` *can* leave the process in an undefined state, so exiting is the "safe" default. **But** for this server the dominant unhandled errors during churn are **per-connection/per-session** failures (a transport error, a rejected `initialize`, a HubSpot context call failing mid-session) — these do **not** corrupt global process state, and killing the whole process to handle one bad connection is precisely what converts a transient client problem into downtime.

### 5.3 DECISION — classify, don't blanket-exit

Introduce an **error-fatality classifier** that distinguishes:

- **FATAL (must exit):** errors that indicate the process is genuinely unrecoverable —
  - **Pre-listen:** any uncaught error while `!serverListening` (the `serverListening` flag is set `true` only inside the `app.listen()` callback). An error before we accept connections is a boot failure; staying up would black-hole traffic, so we exit and let Railway retry.
  - **Bind-class errno:** `err.code ∈ { EADDRINUSE, EACCES, EADDRNOTAVAIL }` — the port/address cannot be served (in use / privileged / not assignable). Unrecoverable in-process.
  - **Heap-OOM:** `err instanceof RangeError` whose message matches `/heap|out of memory/i`. **Best-effort only** — true V8 heap exhaustion usually aborts the process directly without a catchable error, so this branch fires only for the softer explicit-`RangeError` cases; the circuit breaker (below) is the real backstop for a memory-leak-driven error storm.
  - *(The earlier "configurable allowlist of fatal codes" is realized concretely as the bind-class set above; no separate config knob ships.)*
- **RECOVERABLE (log + continue):** everything else once the server is listening — transport errors, per-session failures, HubSpot API hiccups, JSON-RPC handling errors that escaped a handler.
- **Non-Error reason guard (correctness):** `unhandledRejection`'s `reason` is **not** guaranteed to be an `Error` (a promise may reject with a string, number, OR a plain object). As shipped (`http-server-sdk.ts:532`), the classifier guards with **`if (!(err instanceof Error)) return false`** (→ RECOVERABLE post-listen). This means **all non-`Error` reasons are recoverable — strings, numbers, *and* plain objects alike** — and only genuine `Error` instances are classified by `.code` / `RangeError` inspection. Note the consequence for tests: a plain object such as `{ code: 'EADDRINUSE' }` is **RECOVERABLE**, not fatal, because it is not an `Error` instance, so its `.code` is never read. The guard sits *after* the pre-listen check (which returns fatal first) and *before* any `.code`/`.message` dereference, so the classifier never touches a property on a non-`Error` value and can never itself throw. Without it, a throw inside the classifier would surface as a **new** `uncaughtException`, re-entering the handler (recursion hazard).

**Behavior:**

Both signals funnel into the shared `handleUncaught(err, source)`; the matrix below is the classification outcome, not two separate code paths:

| Signal (via `handleUncaught`) | Server not yet listening | Server listening + classified RECOVERABLE | Server listening + classified FATAL |
|--------|--------------------------|-------------------------------------------|-------------------------------------|
| `uncaughtException` | `fatal` log → `shutdown()` → exit (startup must fail loudly) | `error` log (sampled key `uncaught-recoverable`), **do NOT exit**; increment the crash-rate counter (breaker may trip — see below) | `fatal` log → `shutdown()` → exit |
| `unhandledRejection` | same (non-Error reason guard makes pre-listen classification safe) | `error` log (sampled), **do NOT exit** | `fatal` log → `shutdown()` → exit |

- **DECISION — single funnel:** both `process.on('uncaughtException')` and `process.on('unhandledRejection')` route into one `handleUncaught(err, source)` so classification + breaker bookkeeping is single-sourced (cleaner than the per-handler sketch the table implies).
- **DECISION — crash-rate circuit breaker (anti-thrash guard):** keep a rolling count of *recoverable* uncaught errors. If it exceeds a threshold (default `UNCAUGHT_FATAL_THRESHOLD = 25` within `UNCAUGHT_WINDOW_MS = 60000`, rolling-window reset mirroring the sampler), treat the situation as systemic and *then* tear down (let Railway restart) — so we never spin forever swallowing a tight error loop, but we also don't exit on the first transient. **As shipped, the breaker path calls `shutdown('recoverable-crash-rate')`** (graceful drain). A direct `process.exit(1)` was also reviewed and is acceptable — for an already-wedged process direct-exit is arguably safer (a starved event loop could hang inside `shutdown()`), so if the drain is ever observed to hang on the wedged path, switching this one call to direct-exit is a sanctioned follow-up. Either way, a **terminal `fatal` line is logged FIRST and is NOT routed through the sampler** — a restart cause must never be suppressed.
- **DECISION — handler re-entrancy guard (committed `353180d`):** the body of `handleUncaught` is wrapped in `try/catch`; if classification, sampling, or breaker bookkeeping itself throws, a last-resort `console.error` + `process.exit(1)` fires rather than letting the throw re-enter the handler. This closes the recursion class the non-Error guard also defends against — belt and suspenders on the one path where a bug would otherwise be self-amplifying.
- **CONSTRAINT C2 preserved:** `SIGTERM` (`:496-506`) and `SIGINT`→`shutdown` (`:545`) are **unchanged**. Only the two unhandled-error handlers change (now via the shared `handleUncaught`). Intentional shutdown still drains gracefully.

### 5.4 Why this is safe given C1

Not exiting on a recoverable per-session error leaves the *other* sessions' per-session `McpServer`/transport intact — which is only correct *because* sessions are isolated (`17283b1`). A shared `McpServer` would make "continue after error" dangerous (one corrupt server poisons all sessions). The isolation that `17283b1` introduced is what *makes* graceful degradation viable here. This change leans on C1; it does not threaten it.

---

## 6. Change 3 — Session-Not-Found Grace (deliverable 3, H1 mitigation)

### 6.1 The three rejection paths (FACT, from PREPARE Addendum A2)

| Path | Status | JSON-RPC code | Message | Source |
|------|--------|---------------|---------|--------|
| App POST, unknown session **record** | 400 | -32000 | `Invalid or expired session ID` | `http-server-sdk.ts:223-231` |
| SDK `validateSession`, session-ID **mismatch** (non-init) | 404 | -32001 | `Session not found` | SDK `streamableHttp.js:484-494` |
| SDK `validateSession`, **header absent** | 400 | -32000 | `Bad Request: Mcp-Session-Id header is required` | SDK `streamableHttp.js:461-471` |

The app's own POST path (`:208-231`) intercepts a known-but-unknown session **before** the SDK path runs, so for our server the dominant reject is the one at `:223-231` — currently **400 / -32000 `Invalid or expired session ID`**, which Change 3 (§6.3) aligns to **404 / -32001 `Session not found`** to match the SDK path (row 2).

### 6.2 The problem

A reconnect storm is *expected* client behavior on session loss — the goal is **make one re-init succeed, and make the reject log cheap**, not to eliminate re-init. Two sub-problems:

1. **The reject must be unambiguous** so a well-behaved client re-`initialize`s *once* and the new session works. It already does (the client just sends a fresh `initialize` with no session header → new session). The status code is the open question.
2. **The reject log line must not flood** (the H1 vector the lead flagged).

### 6.3 DECISION — response contract

> **Revised after team-lead consult (2026-06-02).** An earlier draft kept the existing `400`/`-32000` on a minimal-change rationale. The team-lead correctly flagged that `404` is the MCP Streamable HTTP spec's *canonical* "session gone → re-initialize" signal, and that a custom `error.data` field on a `400` may simply be ignored by the claude.ai connector. Since Change 3 already edits this exact response, the marginal cost of doing it spec-correctly is one line. **The decision below is now `404`.**

- **Return `404` / JSON-RPC `-32001` `Session not found`** for an unknown/expired session record at `http-server-sdk.ts:223-231`, **matching the SDK's own `validateSession` mismatch path** (§6.1 row 2) so the client sees **one consistent re-init signal** regardless of whether the app path or the SDK path catches the dead session:
  - Status: `404` (was `400`). JSON-RPC code: `-32001` (was `-32000`). Message: `Session not found`.
  - Add `error.data: { reason: 'session_not_found', action: 'reinitialize' }` as belt-and-suspenders — but the **status code is the load-bearing signal**, not the data field.
  - **Rationale for 404 over 400:** the spec defines `404` as "session terminated/unknown → client SHOULD start a new session by re-initializing," and the SDK already returns `404`/`-32001` for an ID mismatch (§6.1 row 2) — so `404` is the signal the connector is most likely to have explicit re-init handling for. Staying on `400` risks the connector treating it as a malformed-request **hard fail** (no re-init → broken session) or **retrying the same dead ID** (→ the exact loop we are killing). A2's "400-vs-404 is client-dependent" caveat cuts *toward* the spec default, not away from it: when client behavior is unknown, the spec-canonical code is the safest bet.
  - **Header-absent case unchanged:** a request with **no** `Mcp-Session-Id` header on a non-init POST is still a `400` (it is genuinely a malformed request, §6.1 row 3); only the *known-header-but-unknown-record* case moves to `404`.
  - **CONSULT-CONFIRMED:** preparer Addendum A2 documents the three codes; aligning the app POST path to `404`/`-32001` makes the app path and the SDK-internal path emit the *same* code for the same semantic condition (session unknown), removing the cross-path inconsistency A2 surfaced.
  - **Post-deploy empirical check (carried by team-lead):** with `404` + single-replica + sampler, "does the real connector re-init exactly ONCE?" should resolve YES. If it still loops on a `404`, that is a connector bug, not a response-shape choice — a clean diagnostic boundary.
- **DECISION — sample the reject log.** Route the `:219` (`Session not found, client may need to reinitialize`) and `:216` (`Session not active`) `warn` lines through the Lever-B sampler (§4.5) under keys `session-not-found` / `session-not-active`. A 1000-attempt reconnect burst then produces ≤5 log lines/sec + a periodic summary, instead of 1000 lines.
- **DECISION — do NOT auto-recover server-side.** We deliberately do **not** try to silently mint a new session for a request bearing a dead ID (that would mask the affinity problem and break JSON-RPC id semantics). The client re-init path is correct; we make it clean and observable.

### 6.4 Interaction with the structural fix

Change 3 reduces the *cost* of a reconnect storm (log + clarity) but does not remove its *cause* (affinity loss). The cause is addressed operationally by Change 5 (single replica). Both are needed: even single-replica, a process restart invalidates sessions and a client must re-init cleanly — Change 3 covers that; Change 5 removes the multi-replica affinity churn entirely.

---

## 7. Change 4 — Cleanup Interval Dedupe (deliverable 4, H3)

### 7.1 FACT — the duplicate

Two 60 s intervals call the **same** `cleanupStaleSessions`:
- `session-manager-sdk.ts:41-44` (in the `SessionManager` constructor, stored as `this.cleanupInterval`).
- `http-server-sdk.ts:169` (`setInterval(() => sessionManager.cleanupStaleSessions(), 60 * 1000)` — not stored, never cleared).

And `cleanupStaleSessions` (`session-manager-sdk.ts:145-164`) has **no re-entrancy guard**, so overlapping ticks can both enumerate and both call `closeSession` on the same stale set.

### 7.2 DECISION

- **Remove the external interval** at `http-server-sdk.ts:169`. The `SessionManager`-owned interval (`:41-44`) is the single source of truth: it is stored, cleared in `shutdown()` (`:193-195`), and lifecycle-correct. The external one is an orphan (never cleared — a small leak on hot-reload) and redundant.
- **Add a re-entrancy guard** to `cleanupStaleSessions`: a private `private cleanupRunning = false;` flag; early-return if already running; `try/finally` to reset. `closeSession` is `async`, and `cleanupStaleSessions` currently calls it without awaiting in a loop (`:160-162`) — the guard prevents a slow cleanup pass from overlapping the next tick.
- **Optional hardening (DECISION, low-risk):** make `cleanupStaleSessions` `await` the `closeSession` calls (it is already effectively fire-and-forget today). Combined with the re-entrancy flag this guarantees no overlap. Keep the signature returning `Promise<void>`; the interval callback does not need to await it.
- **CONSTRAINT:** `SESSION_TIMEOUT_MS` (10 min) and the `status === 'closing'` eviction predicate (`:152`) are unchanged — this is dedupe + guard only, not a policy change.

---

## 8. Change 5 — Replica / Redis Recommendation (deliverable 5)

### 8.1 DECISION — single replica + autoscaling OFF

**Recommendation (operational, Railway dashboard + `railway.json`):**

- Pin the service to **exactly 1 replica** and **disable autoscaling** for this service.
- **Why (the load-bearing rationale):** A "session" in this server is a **live in-process object** — an open SSE stream plus a per-session `McpServer` and `StreamableHTTPServerTransport` (`session-manager-sdk.ts:23-31`), held in an **in-memory `Map`** (`:34`) with **no shared store** (PREPARE Addendum A1: Redis is greenfield, not scaffolding — no client lib, zero `src/` references). If Railway runs more than one replica (or autoscales up), a client's session id is known to **only one** replica. Any request the load balancer routes to a *different* replica gets `400`/`404` (§6.1) → the client re-initializes → **the H1 reconnect storm**. With a single replica, every request for a live session reaches the replica that owns it, and the only re-init events are genuine restarts (handled cleanly by Change 3).
- **CONSTRAINT for CODE/ops:** if the Railway service currently has autoscaling enabled or `numReplicas > 1`, that is the most likely structural driver of H1 and must be corrected as part of this fix. This is a **dashboard/config change**, not code. The architect flags it for the team-lead to apply or confirm.

> **`railway.json` note:** replica count / autoscaling is typically a Railway *service setting* (dashboard), not always expressible in `railway.json`. If it is expressible in this project's Railway config, set it there for reproducibility; otherwise document the dashboard setting in the project doc. CODE phase should confirm where it lives before editing `railway.json` blindly.

### 8.2 Redis — scoped OUT (document the future path only)

Per PREPARE Addendum A1 and the lead directive, **do not design or implement Redis in this fix.** Document the future path verbatim so it is not re-litigated:

> If horizontal scaling later becomes a hard requirement, a shared session store is **not** a wiring task — it is a real refactor: (1) add a Redis client dependency; (2) introduce an **async store interface** behind the `SessionManager` API (its currently-synchronous `getSession`/`closeSession`/etc. signatures must become `Promise`-returning, rippling into every call site in `http-server-sdk.ts`); and (3) accept that the live `transport` + `McpServer` + `eventStore` **cannot be serialized to Redis** — only session *metadata*/affinity can. The transport must still live on the replica that owns the connection. Therefore the tractable horizontal-scaling design is **sticky routing by `Mcp-Session-Id`** (load-balancer affinity to the owning replica), *optionally* backed by a Redis metadata store for cross-replica visibility — a **separate, larger effort**, not this fix.

### 8.3 Restart policy

`ON_FAILURE` / max-10 (`railway.json:9-10`) is **reasonable and unchanged**. Change 2 (not exiting on recoverable errors) is what prevents this policy from manufacturing the restart loop; the policy itself is correct as a backstop for genuinely-fatal failures.

---

## 9. File-by-File Change Map (deliverable 6 — for CODE phase)

### 9.1 `src/utils/logger.ts`

- **ADD** an exported, dependency-free log sampler: `createLogSampler(logger)` returning `sample(key, level, obj, msg)` (or a standalone `sampledLog(...)`). Token-bucket per key: ≤ `LOG_SAMPLE_MAX_PER_SEC` (default 5) emissions/sec/key; on throttle increment a per-key suppressed counter and flush a single summary line per `LOG_SAMPLE_SUMMARY_MS` (default 10000). First occurrence in a quiet window always logs. (§4.5)
- **DO NOT** change the prod `debug→info` guard (`:53-54`) or add a Pino transport. (§4.4, C4)

### 9.2 `src/http-server-sdk.ts`

- **DEMOTE to `debug`** (Lever A, §4.2): lines `199`, `265`, `275`, `304`, `317`, `365`, `370`, `382`, `282`, `411`, `416`.
- **ROUTE through sampler** (Lever B, §4.5 / §6.3): `216` (`session-not-active`), `219` (`session-not-found`), `237` (`invalid-mcp-request`), `253` (`session-capacity`), `289` (`transport-error`).
- **CHANGE the session-not-found POST response** (`223-231`, §6.3): status `400`→`404`, JSON-RPC code `-32000`→`-32001`, message → `Session not found` (matching the SDK `validateSession` path); add `error.data: { reason: 'session_not_found', action: 'reinitialize' }`. **Do NOT** change the header-absent `400` case — only the known-header-but-unknown-record case moves to `404`.
- **REMOVE** the duplicate external cleanup interval (`169`, §7.2).
- **REPLACE** the two unhandled-error handlers (`548-556`, §5.3): add an `isFatalError(err)` classifier + a `serverListening` flag (set `true` in the `app.listen` callback at `:487`) + a recoverable-crash-rate counter; recoverable post-listen errors log (sampled) and continue; fatal or pre-listen errors `fatal`-log → `shutdown()`. Threshold-exceed → `shutdown()`.
- **KEEP unchanged** (C1/C2/C3): `createSessionMCPServer` (`138-163`), per-session `mcpServer.connect` (`303`), `SIGTERM` (`496-506`), `shutdown()` (`509-542`), `SIGINT` (`545`).

### 9.3 `src/core/session-manager-sdk.ts`

- **DEMOTE to `debug`** (§4.2): lines `70`, `95`, `123`.
- **KEEP** `158` (`Cleaning up stale sessions`, `info`) and `51` (`Replacing existing session`, `warn`).
- **ADD re-entrancy guard** to `cleanupStaleSessions` (`145-164`, §7.2): private `cleanupRunning` flag, early-return-if-running, `try/finally` reset; optionally `await` the `closeSession` calls inside. Keep the interval at `41-44` as the sole cleanup timer (already cleared in `shutdown()`).
- **DO NOT** reintroduce `lastActivity` writes in `sendHeartbeat` (`127-143`, C3).

### 9.4 `railway.json` / Railway dashboard

- **CONFIRM/SET** single replica + autoscaling off (§8.1). Likely a dashboard setting; edit `railway.json` only if this project expresses replica count there. Do **not** change `healthcheckPath`, restart policy, or `LOG_LEVEL`.
- **OPTIONAL:** add the new sampler knobs as documented env vars (`LOG_SAMPLE_MAX_PER_SEC`, `LOG_SAMPLE_SUMMARY_MS`) — not required since defaults are safe.

### 9.5 Files explicitly NOT touched (no-touch list)

- `src/core/event-store-sdk.ts` — no change; session cleanup already calls `cleanupStream`/`cleanup` (`session-manager-sdk.ts:104-105`).
- `src/core/meta-tools-factory.ts`, `bcp-tool-delegator.ts`, context providers — out of scope; per-session registration cost is a non-goal (§2.2).
- `src/middleware/security.ts` — **no change.** The HTTP rate limiter stays as-is; we deliberately do **not** flip `skipFailedRequests` (that would change request throttling semantics and risk legitimate retries; the log sampler is the correct, narrower lever — §4.1).
- `src/http-server.ts` (legacy) — not the production entry point; untouched.
- `CLAUDE.md` — gitignored / absent in worktree; do not create. See §11 flag.

> **Test-pin note (per architect spec-completeness discipline):** this is a TypeScript/Jest project; there are no Python-style structural-phrase/character-budget pins. The relevant pins are the **existing Jest suites** (notably `http-server-sdk` tests added in `72e1f4c`). CODE must run `npm test` (which requires `node --experimental-vm-modules`; do NOT use `npx jest` directly) and, in the **same commit** as Change 3, update any test that asserts on the **old** session-not-found response at `:223-231` — both the **status code (`400`→`404`)**, the **JSON-RPC code (`-32000`→`-32001`)**, and the **message string** change (§6.3). A test asserting `expect(res.status).toBe(400)` on the unknown-session path is the most likely pin to trip; it must move to `404`. TEST phase enumerates the scenarios below.

---

## 10. Test Scenarios (deliverable 6 — for TEST phase)

| ID | Scenario | Type | Pass criteria |
|----|----------|------|---------------|
| **T1** | **Log-volume-per-cycle.** Drive N full session open→close cycles at prod log level (`info`). | Integration | Lifecycle `info` lines emitted = **0**; total log lines/sec stays `< 50` even at 1000 cycles/sec. Verifies Lever A + the cap is unreachable from churn. |
| **T2** | **Reconnect-storm reject sampling.** Fire 1000 POSTs bearing an unknown `mcp-session-id` in 1 s. | Integration | `session-not-found` log lines ≤ `LOG_SAMPLE_MAX_PER_SEC`/sec + one periodic summary line; response is **`404`/`-32001`** with `error.data.action === 'reinitialize'` (matches the SDK mismatch path). A separate assertion confirms a **header-absent** non-init POST still returns `400` (unchanged). Verifies §4.5 + §6.3. |
| **T3** | **Churn-doesn't-wedge.** Sustained open/close churn for ≥ 30 s; concurrently poll `GET /health`. | Integration / load | `/health` keeps returning `200` within healthcheck timeout (30 s) throughout. Verifies the event loop is not starved and the flood is gone. |
| **T4** | **Crash-recovers-without-exit-loop.** Inject a recoverable `unhandledRejection` (e.g. a per-session async throw) after the server is listening. | Unit + integration | Process does **not** exit; an `error`-level (sampled) line is logged; subsequent requests still served. Then exceed `UNCAUGHT_FATAL_THRESHOLD` and assert a controlled `shutdown()` is invoked. Verifies §5.3. |
| **T5** | **Fatal still exits.** Inject a FATAL-classified error (e.g. simulate `EADDRINUSE` / pre-listen throw). | Unit | `isFatalError` returns true; `shutdown()`→exit path taken. Verifies the classifier does not swallow genuine fatals. |
| **T6** | **SIGTERM unchanged (C2 regression).** Send `SIGTERM`. | Integration | Graceful drain: HTTP server closes, sessions closed, `exit(0)` within timeout — identical to pre-change behavior. |
| **T7** | **Per-session McpServer not regressed (C1 regression).** Open ≥ 2 concurrent sessions; exercise each. | Integration | Each session gets its own `McpServer`; an init on session B does not break session A's response path. (Guards `17283b1`.) |
| **T8** | **Cleanup dedupe (H3).** Run with fake timers; advance two 60 s ticks. | Unit | `cleanupStaleSessions` runs on **one** interval only; re-entrancy guard prevents overlapping execution; no double `closeSession` on the same id. Verifies §7.2. |
| **T9** | **Heartbeat lastActivity non-write (C3 regression).** Let a session idle past timeout with heartbeats firing. | Unit | Session is eventually evicted (heartbeat did not refresh `lastActivity`). Guards the original zombie-leak fix. |

---

## 11. Risks, Flags, and Handoff Notes

- **R1 — Demoting lifecycle logs reduces prod observability.** Mitigation: they remain at `debug` (visible in staging and via a temporary `LOG_LEVEL=debug` toggle for live debugging), and the new sampled reject lines + the kept startup/shutdown/`Cleaning up stale sessions` lines preserve the signal that actually matters. The `/health` session stats (`:439-462`) remain the primary in-band observability surface; consider (optional, non-blocking) adding a churn counter to `/health` per PREPARE §9.6 — flagged, not required.
- **R2 — Single-replica is a horizontal-scaling ceiling.** Accepted deliberately (§8). The future path (sticky routing + optional Redis metadata) is documented so it is a conscious decision, not a surprise.
- **R3 — Not-exiting on recoverable errors could mask a real bug.** Mitigation: the crash-rate circuit breaker (§5.3) still forces a controlled restart under systemic failure, and recoverable errors are logged (sampled) rather than silently swallowed.
- **R4 — Replica/autoscaling setting may live in the Railway dashboard, not `railway.json`.** CODE/ops must confirm where it lives before editing config. Flagged for team-lead.
- **CLAUDE.md flag (per task constraint):** the production-server section of `CLAUDE.md` already documents the per-session `McpServer` gotcha. **No CLAUDE.md edit is needed for this fix**, but if the team later pins operational guidance, the single-replica requirement (§8.1) and the log-sampler knobs (§4.5) are the two facts worth recording. `CLAUDE.md` is gitignored/absent in this worktree — not edited here.

---

## 12. Reasoning Chain (design decisions ↔ PREPARE evidence)

1. PREPARE proved the flood is a *symptom* of session termination (onclose fires only from `close()`, never ordinary traffic; SDK-confirmed). ⇒ The fix must reduce *churn cost* and *churn cause*, not just log volume. Hence five coordinated changes, not just a log-level edit.
2. The May 19 logs are unrecoverable ⇒ no single hypothesis isolable ⇒ **defense-in-depth** across H1/H2/H3 (PREPARE §6, Addendum A4). Each change is independent and cheap, so shipping all is justified even though only one root cause may be active.
3. Lifecycle logs are ~12 `info`/cycle and *all emitted in prod* (PREPARE §4); the prod level is `info` (`logger.ts:53-54`, `railway.json:19`). ⇒ Demoting to `debug` makes them free in prod (Lever A) — the cheapest possible flood fix for the happy path.
4. The lead's CRITICAL insight: reject lines flood too under H1, and the HTTP limiter has `skipFailedRequests: true` (`security.ts:37`) so it does **not** throttle them. ⇒ A log-side token-bucket sampler (Lever B) is *required*, keyed on the reject paths — the only lever covering the error path.
5. H2's mechanism is unconditional `process.exit` on unhandled errors (`:548-556`) × Railway `ON_FAILURE`/max-10 (`railway.json:9-10`). ⇒ Classify fatal vs recoverable; only exit on genuine fatals; circuit-breaker to bound a systemic loop (§5). Safe *because* sessions are isolated by `17283b1` (Addendum A3) — graceful degradation is viable only with per-session isolation.
6. H1's structural cause is in-memory sessions × possible multi-replica (Addendum A1: Redis is greenfield, not wired). A live transport can't migrate across processes ⇒ Redis is not the first-line fix; **single replica + autoscaling off** is (§8). Redis documented as a future sticky-routing effort only.
7. The session-not-found reject is the H1 log vector *and* the client-recovery signal (Addendum A2's three codes). ⇒ Return `404`/`-32001` `Session not found` (the spec-canonical re-init signal, matching the SDK's own mismatch path so app and SDK paths agree), add `error.data {reason, action: 'reinitialize'}` as belt-and-suspenders, and sample the log (§6). *(Revised from an earlier `400`-keep draft after team-lead consult — `404` is spec-correct and the marginal cost is one line since Change 3 already edits this response; the header-absent case stays `400`.)*
8. The duplicate 60 s interval + un-guarded `cleanupStaleSessions` (PREPARE §6 H3) is a real defect regardless of which hypothesis dominates ⇒ remove the orphan interval, add a re-entrancy guard (§7).
9. Every change is checked against C1/C2/C3 (per-session McpServer, SIGTERM drain, heartbeat non-write) — all verified intact today (Addendum A3) and preserved by this design (§2.3, §9).
```