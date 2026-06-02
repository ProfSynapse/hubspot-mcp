# PREPARE: MCP Log-Flood / Railway Session-Churn Investigation

**Feature/Incident:** `mcp-log-flood`
**Author:** PACT Preparer (`preparer`)
**Date:** 2026-06-02
**Phase:** Prepare (read-only investigation — no application code changed)
**Worktree:** `/mnt/f/Code/hubspot-mcp/.worktrees/fix-mcp-log-flood` (branch `fix-mcp-log-flood`)
**Deployment under investigation:** `https://hubspot.synapticlabs.ai/mcp` (Railway), entry `src/http-server-sdk.ts`

> **Convention used throughout:** **FACT** = confirmed by reading code in this worktree or the SDK source in `node_modules`. **HYPOTHESIS** = requires runtime confirmation; the production server is not reachable from this sandbox, so several conclusions rest on code reasoning + log-pattern inference. Every fact carries a `file:line` ref.

---

## 1. Executive Summary

The production HubSpot MCP server intermittently becomes unreachable (TLS/TCP/DNS all succeed, but every HTTP request — including `GET /health` — hangs), preceded in Railway logs by a tight repeating pair `Transport closed, cleaning up session` / `Session closed and removed`, then `Railway rate limit of 500 logs/sec reached … Messages dropped: 11218` (~May 19 2026).

Two distinct problems are entangled and **must be separated** in the fix:

1. **The log flood is a symptom amplifier, not the root cause.** Each session lifecycle emits **~9 `logger.info` lines** (enumerated in §3). A session churn of only ~55 open/close cycles per second is enough to exceed Railway's 500 logs/sec replica cap. The flood is downstream of the churn.

2. **The churn is the root cause to find.** Something drives sessions to open and close in a tight loop. After tracing the lifecycle against the MCP SDK transport source, the **leading hypothesis is a client-side reconnect/teardown loop** (Claude connector repeatedly initializing then `DELETE`-ing or dropping the SSE stream), with a **strong secondary hypothesis of a crash-restart loop** (`restartPolicyType: ON_FAILURE`, `restartPolicyMaxRetries: 10`). The two are distinguishable by log-pattern shape (§6) and Railway restart events.

**Key falsifications from code reading** (these candidate triggers are largely ruled out):
- **(b) Railway healthcheck hitting `/mcp`** — FALSE. `railway.json` `healthcheckPath` is `/health`, and the Dockerfile `HEALTHCHECK` also hits `/health`. Neither probes `/mcp`, so probes do not create MCP sessions. (`railway.json:11`, `Dockerfile:37-49`)
- **(d) Transport closing after every request (stateless-style)** — FALSE. `sessionIdGenerator` is set (stateful mode), and the SDK only calls `transport.close()` (→ app `onclose`) on a **DELETE** request or explicit app-initiated close — **not** on normal POST/SSE request completion. (`http-server-sdk.ts:271`; SDK `streamableHttp.js:373-407, 426-437, 517-527`)

**Hang-vs-flood causality** (§5): the `/health` hang is **not** caused by synchronous/blocking log emission — Pino is configured in default async mode with no blocking transport (§4). The hang is most consistent with **(b) Railway throttling/replica saturation once the 500/sec cap trips** and/or **(c) event-loop / process saturation from the churn itself** (rapid session create/destroy + per-session `setInterval` heartbeats + `mcpServer.connect`/`close` churn), not with the logger blocking on a write.

**The single most load-bearing unknown:** is the churn a *steady* tight loop (favors client reconnect loop / stuck-session eviction) or a *single burst that then wedges* (favors crash-restart loop or a one-time storm + failure to recover)? This is answerable from the Railway log timeline (steady high rate vs one spike + restart events) even without sandbox reachability — see §6 "Evidence that would settle it."

---

## 2. Methodology

1. Read in full: `src/http-server-sdk.ts`, `src/core/session-manager-sdk.ts`, `src/core/event-store-sdk.ts`, `src/utils/logger.ts`, `src/middleware/security.ts`, `src/config/environment.ts`.
2. Read deploy config: `railway.json`, `Dockerfile`, `package.json` (start script).
3. Read the MCP SDK transport source actually installed (`@modelcontextprotocol/sdk@1.17.4`, `node_modules/@modelcontextprotocol/sdk/dist/cjs/server/streamableHttp.js`) to determine **exactly when `transport.onclose` fires** — the crux of the churn question.
4. Reviewed `git show 17283b1` to avoid proposing a regression of the per-session-McpServer fix.
5. Requested incident context from the `secretary` (client identity, log-pattern shape, restart history) — see §8.

---

## 3. The Logging Hot Path (FACT)

### 3.1 Per-session lifecycle log lines

Every successful session open→close cycle emits the following. **Bold** = the two pairs the team-lead observed flooding.

| # | Site | Level | Message | When it fires |
|---|------|-------|---------|---------------|
| 1 | `http-server-sdk.ts:199` | `info` | `MCP POST request received` (object: sessionId, method, isInitialize) | every POST to `/mcp` |
| 2 | `http-server-sdk.ts:265` | `info` | `Creating new session for initialization request` | each initialize |
| 3 | `http-server-sdk.ts:275` | `info` | `Transport session initialized` | `onsessioninitialized` callback |
| 4 | `http-server-sdk.ts:304` | `info` | `MCP server connected to new transport` | after `mcpServer.connect()` |
| 5 | `http-server-sdk.ts:317` | `info` | `Session created and activated successfully` | after successful init |
| 6 | `session-manager-sdk.ts:70` | `info` | `Session created` (object: totalSessions) | inside `createSession()` |
| 7 | `http-server-sdk.ts:365` | `info` | `SSE connection request` | each `GET /mcp` (SSE open) |
| 8 | `http-server-sdk.ts:382` | `info` | `SSE stream established` | after SSE `handleRequest` |
| 9 | `http-server-sdk.ts:370` | `info` | `SSE connection closed` | SSE `res.on('close')` |
| 10 | **`http-server-sdk.ts:282`** | **`info`** | **`Transport closed, cleaning up session`** | `transport.onclose` → see §3.3 |
| 11 | `session-manager-sdk.ts:95` | `info` | `Closing session` | top of `closeSession()` |
| 12 | **`session-manager-sdk.ts:123`** | **`info`** | **`Session closed and removed`** (object: remainingSessions) | end of `closeSession()` (finally) |

**A full open→close cycle therefore emits ~10–12 `info` lines.** At Railway's 500 logs/sec cap, that means **~40–50 complete cycles/sec is enough to trip the limit** — a very low bar for a tight reconnect loop. The `11218` dropped count is consistent with sustained churn over a multi-second window.

### 3.2 Other relevant lifecycle logs (conditional)

| Site | Level | Message | Trigger |
|------|-------|---------|---------|
| `http-server-sdk.ts:216` | `warn` | `Session not active, cleaning up` | POST with known-but-inactive session → calls `closeSession` |
| `http-server-sdk.ts:219` | `warn` | `Session not found, client may need to reinitialize` | POST with unknown session ID |
| `http-server-sdk.ts:237` | `error` | `Invalid MCP request - missing session or not initialization` | non-init POST w/o session |
| `http-server-sdk.ts:253` | `warn` | `Session capacity reached, rejecting new connection` | `getSessionCount() >= 100` |
| `http-server-sdk.ts:289` | `error` | `Transport error occurred` | `transport.onerror` |
| `http-server-sdk.ts:411` | `info` | `Session termination request` | each `DELETE /mcp` |
| `http-server-sdk.ts:416` | `info` | `Session termination handled by transport` | after DELETE handled |
| `session-manager-sdk.ts:51` | `warn` | `Replacing existing session` | createSession on existing ID |
| `session-manager-sdk.ts:158` | `info` | `Cleaning up stale sessions` | reaper finds stale/closing sessions |
| `session-manager-sdk.ts:87,135` | `debug` | status update / heartbeat | suppressed in prod (level=info) |

> **Note:** A DELETE-driven churn loop adds lines #1, the DELETE pair (`:411`, `:416`), and the close pair (`:282`, `:95`, `:123`) — i.e. the observed `Transport closed`/`Session closed and removed` pair is exactly what a DELETE-then-reinitialize loop produces.

### 3.3 When does `transport.onclose` (line 282) actually fire? (FACT — the crux)

App handler: `http-server-sdk.ts:280-285` assigns `transport.onclose` to log `Transport closed, cleaning up session` and call `sessionManager.closeSession(newSessionId)`.

The SDK fires `this.onclose()` **only from `async close()`** (`streamableHttp.js:526`). `close()` is invoked from exactly two places:
- **DELETE request:** `handleDeleteRequest` (`streamableHttp.js:434-435`) calls `_onsessionclosed` then `this.close()`. → **a client DELETE triggers the app onclose.**
- **App-initiated:** `session.transport.close?.()` inside `SessionManager.closeSession` (`session-manager-sdk.ts:115`). (This is the *reverse* path — onclose may already be running; guarded because closeSession early-returns if the session is already gone, `session-manager-sdk.ts:93`.)

**A normal POST does NOT call `close()`.** For a POST containing JSON-RPC requests, the SDK opens an SSE stream (`Content-Type: text/event-stream`, `streamableHttp.js:373-396`) and only registers `res.on("close")` to delete the per-request stream mapping (`:398-400`) — it never calls the app `onclose`. **This is why hypothesis (d) is false: requests do not tear down the session.**

➡️ **Implication for the churn:** the `Transport closed`/`Session closed and removed` pair is driven by **either client `DELETE /mcp` calls, dropped SSE connections that the client treats as session-end, or the stale-session reaper** — not by ordinary request traffic.

---

## 4. Logger Configuration & Event-Loop Blocking (FACT)

- **Library:** Pino `^8.21.0` (`package.json:34`), created via `createLogger` in `src/utils/logger.ts:21-79`.
- **Default level (prod):** `info`. `http-server-sdk.ts:52-57` passes `level: config.LOG_LEVEL || 'info'`; Railway prod sets `LOG_LEVEL=info` (`railway.json:19`). The logger additionally **forces debug→info in production** (`logger.ts:53-54`). So `logger.debug` lines (heartbeat, status updates) are **suppressed in prod**; all the `info` lines in §3.1 **are emitted**.
- **Transport/destination:** **None configured.** No `pino.transport`, no `pino-pretty`, no `pino.destination`, no `sync` option anywhere in `logger.ts` (grep confirmed empty). Pino therefore uses its **default destination: `process.stdout` (fd 1) in asynchronous, non-blocking mode** (Pino batches writes via an internal buffer and `sonic-boom`-style flushing; the default `pino()` writer is non-blocking).
- **Two logger instances** are created (one in `http-server-sdk.ts:52`, one in `session-manager-sdk.ts:16`) — harmless duplication, both write to stdout.

**Can log emission block the event loop?** **HYPOTHESIS: No, not materially.** With the default async Pino writer to stdout, individual `logger.info` calls return quickly and do not synchronously drain to the OS. The realistic failure mode is **not** a blocked event loop from logging; it is:
- (i) **stdout backpressure** — if Railway's log ingestion throttles/blocks the container's stdout pipe once the 500/sec cap trips, Pino's buffer can grow and, in extreme cases, writes to a full pipe can apply backpressure. This is a *consequence* of the flood, not the churn cause.
- (ii) **CPU/event-loop saturation from the churn work itself** — each cycle does `new EnhancedEventStore()`, `createSessionMCPServer()` (which runs `MetaToolsRegistrationFactory.registerAllTools` — non-trivial), `mcpServer.connect()`, `mcpServer.close()`, `setInterval`/`clearInterval` for heartbeats, plus JSON serialization of ~10 log objects. At hundreds of cycles/sec this can starve the event loop enough to make `GET /health` (a trivial sync handler at `http-server-sdk.ts:439`) appear to hang.

> ⚠️ **Sub-finding to flag for ARCHITECT:** `createSessionMCPServer` re-runs full tool registration **per session** (`http-server-sdk.ts:138-163`). This was a deliberate trade-off in commit `17283b1` (per-session McpServer to avoid `_transport` replacement) — **do not revert it** — but it makes each session creation more expensive, which amplifies churn-driven CPU cost. A lighter-weight per-session server (registering already-built tool definitions) may be worth considering in ARCHITECT, *without* reverting the per-session isolation.

---

## 5. Hang-vs-Flood Causality (required named subsection per team-lead)

The question: is the `/health` hang caused by **(a)** synchronous/blocking log emission stalling the event loop, **(b)** Railway throttling/saturating the replica once the 500/sec cap trips, or **(c)** something else (event-loop saturation from churn work, or process crash-restart)?

| Cause | Verdict | Evidence |
|-------|---------|----------|
| **(a) Blocking log emission** | **Rejected (low confidence it's the driver)** | Pino default async writer, no blocking transport (`logger.ts`, §4). Logging does not synchronously stall the loop. |
| **(b) Railway throttle/replica saturation post-cap** | **Plausible contributor** | The `Messages dropped: 11218` line is Railway-side; once a replica's log pipe is saturated, stdout backpressure + Railway-side throttling can degrade the whole replica. But this is *triggered by* the flood, which is *triggered by* the churn. |
| **(c-i) Event-loop saturation from churn work** | **Leading mechanical cause of the hang** | `GET /health` is a trivial synchronous handler (`http-server-sdk.ts:439-462`). For it to hang, the event loop must be starved. Hundreds of full session create/destroy cycles per second (each doing tool registration, connect/close, interval churn, and ~10 JSON-serialized logs) is the most credible loop-starver. |
| **(c-ii) Crash-restart loop** | **Strong alternative** | `restartPolicyType: ON_FAILURE`, `restartPolicyMaxRetries: 10` (`railway.json:9-10`). `uncaughtException`/`unhandledRejection` call `shutdown()` then `process.exit` (`http-server-sdk.ts:548-556`). If churn surfaces an unhandled error, the container exits and Railway restarts it up to 10× — during restart windows `/health` is unreachable, and after 10 failures the service stays down (explaining persistent unreachability). |

**Named conclusion:** The hang is **most consistent with event-loop saturation and/or replica degradation driven by the session churn (c-i + b)**, with a **crash-restart loop (c-ii) as a strong alternative that the Railway restart-event timeline would confirm or refute.** Synchronous logging (a) is **not** the cause. The fix must address the **churn**; reducing log volume alone (e.g. demoting lifecycle logs to `debug`) treats the symptom and would mask, not fix, the underlying loop.

---

## 6. Session-Churn Root Cause — Ranked Hypotheses

> All rankings rest on code reasoning; the server is unreachable from the sandbox. Each entry states what runtime evidence would confirm/refute it.

### H1 — Client reconnect/teardown loop (Claude connector) — **MOST LIKELY**

**Mechanism:** The MCP client (Claude.ai web connector or Claude Desktop) repeatedly establishes a session and then tears it down — either by sending `DELETE /mcp` (→ SDK `close()` → app `onclose` → the observed pair, §3.3), or by dropping the SSE GET stream so the client considers the session dead and re-`initialize`s. A failed/rejected `initialize`, an unhandled tool error, or a protocol-version mismatch can each push a well-behaved client into a fast retry loop.

**Supporting evidence:**
- The observed log pair (`Transport closed, cleaning up session` / `Session closed and removed`) is *exactly* what a DELETE-driven or app-initiated close produces (§3.3). It is **not** produced by ordinary request traffic — so the pair recurring at high rate means sessions are genuinely being *terminated* repeatedly, which points outward to the client or to the reaper (H3).
- `validateSession` returns **404 "Session not found"** for an unknown/expired session ID (SDK `streamableHttp.js:484-494`); the app's own POST path returns **400 "Invalid or expired session ID"** for a missing session record (`http-server-sdk.ts:223-231`). A client that loses session affinity (e.g. Railway load-balancing across replicas, or after a restart) will get these errors and re-initialize — a classic reconnect storm.
- **Multi-replica hazard (HYPOTHESIS):** sessions are stored **in-process in a `Map`** (`session-manager-sdk.ts:34`), not in Redis (despite `REDIS_SESSION_PREFIX` config being present but unused). If Railway runs >1 replica or restarts the replica, every existing session ID becomes invalid on the replica that receives the next request → 404/400 → client re-initializes → churn. The presence of unused `REDIS_SESSION_PREFIX`/`REDIS_URL` config (`environment.ts:43-45`, `railway.json:30`) strongly suggests sessions were *intended* to be shared but currently are not.

**Evidence that would confirm/refute:** Railway access logs showing repeated `POST /mcp` initialize + `DELETE /mcp` (or 404/400 responses on `/mcp`) at the churn rate; client-side logs showing reconnect attempts; replica count > 1.

### H2 — Crash-restart loop — **STRONG SECOND**

**Mechanism:** An unhandled error during the churn (e.g. inside `registerAllTools`, `mcpServer.connect`, a HubSpot context-provider call, or transport error handling) reaches `uncaughtException`/`unhandledRejection`, which call `shutdown()` → `process.exit` (`http-server-sdk.ts:548-556`). Railway restarts (`ON_FAILURE`, max 10). On boot, `initializeGlobalSingletons` makes HubSpot API calls (`http-server-sdk.ts:93-130`); if those fail, startup itself can loop.

**Supporting evidence:**
- `restartPolicyType: ON_FAILURE`, `restartPolicyMaxRetries: 10` (`railway.json:9-10`) — bounded restart loop. After 10 failures the service stays down, which matches "unreachable, `/health` never returns."
- `shutdown()` closes all sessions, which would emit a *burst* of the close pair per restart — distinguishable from a *steady* loop.

**Evidence that would confirm/refute:** Railway **restart/deployment events** in the timeline; whether the close-pair flood arrives in **bursts aligned to restarts** vs a steady stream; presence of `Uncaught exception`/`Unhandled rejection` `fatal` logs (`http-server-sdk.ts:549,554`) or boot logs (`🚀 … listening`, `:488`) recurring.

> **This is the team-lead's first-class "single burst + failure to recover" hypothesis.** The discriminator is log-pattern *shape* (§ below).

### H3 — Idle-session reaper / status-eviction loop — **POSSIBLE, LOWER**

**Mechanism:** Two `setInterval` cleanup timers run concurrently — one created in the `SessionManager` constructor (`session-manager-sdk.ts:41-44`, every 60s) and a **second, redundant** one wired in `http-server-sdk.ts:169` (every 60s) pointing at the *same* `cleanupStaleSessions`. The reaper closes any session whose `status === 'closing'` OR is idle >10min (`session-manager-sdk.ts:152`). Any path that sets a session to `'closing'` (transport error `:291`, SSE error `:375,385`, DELETE `:412`) makes it eviction-eligible on the next tick.

**Why lower:** The reaper runs only every 60s, so by itself it produces *periodic bursts*, not a continuous high-rate flood. It can *amplify* churn (double cleanup of the same set is possible since both intervals call the same method, and `cleanupStaleSessions` is not re-entrancy-guarded), but it is unlikely to be the *primary* driver of a sustained 500/sec flood. The duplicate interval is a real defect worth fixing regardless.

**Evidence that would confirm/refute:** `Cleaning up stale sessions` lines (`session-manager-sdk.ts:158`) appearing at ~60s cadence vs the flood being continuous; whether flood bursts align to minute boundaries.

### H4 — Stateless/per-request transport teardown — **FALSIFIED**

`sessionIdGenerator` is set (`http-server-sdk.ts:271`) → stateful mode; the SDK does not close the transport on normal POST/SSE completion (§3.3). Ruled out by code.

### H5 — Railway healthcheck/probe hitting `/mcp` — **FALSIFIED**

`healthcheckPath: /health` (`railway.json:11`); Dockerfile `HEALTHCHECK` hits `/health` (`Dockerfile:37-49`). Probes never touch `/mcp`, so they cannot create MCP sessions. (A `GET /health` is a plain JSON handler that never opens a session.)

### Ranking summary

| Rank | Hypothesis | Likelihood | Primary discriminating evidence |
|------|-----------|------------|---------------------------------|
| 1 | **H1 Client reconnect/teardown loop** (esp. session-affinity loss across replica/restart, in-memory session Map, unused Redis) | High | `POST initialize`+`DELETE`/404/400 on `/mcp` at churn rate; replica count |
| 2 | **H2 Crash-restart loop** | Med-High | Railway restart events; bursts aligned to restarts; `fatal`/boot logs recurring |
| 3 | **H3 Reaper/eviction loop** | Low-Med | `Cleaning up stale sessions` at ~60s cadence; flood periodicity |
| — | H4 Stateless teardown | Falsified | code |
| — | H5 Healthcheck on `/mcp` | Falsified | code |

### The decisive log-pattern discriminator (answers team-lead's burst-vs-steady question)

Even without sandbox reachability, the **shape of the Railway log timeline settles H1 vs H2 vs H3**:
- **Steady, continuous** close-pairs at high rate, *no* restart events, *no* `🚀 … listening` boot logs recurring → **H1** (client loop against a live process).
- **Bursts of close-pairs aligned with restart/deploy events**, with recurring boot logs and possibly `fatal` lines → **H2** (crash-restart loop).
- **Periodic ~60s bursts** of `Cleaning up stale sessions` → **H3** (reaper).

This is the single most valuable piece of runtime evidence to collect and is obtainable from the existing Railway log history (the ~May 19 window) without reaching the server.

---

## 7. Railway-Side Mitigations Relevant to the Fix (FACT + recommendations)

- **Log level:** Lifecycle logs are `info` and all emitted in prod (§4). Demoting the ~10 per-cycle lifecycle lines to `debug` (or gating them behind a sampling counter) would keep the replica under the 500/sec cap **and stop the flood from masking the real signal** — but this is a **symptom mitigation only**; it must not substitute for fixing the churn.
- **Healthcheck:** `/health` is correct and decoupled from `/mcp` — no change needed there. However, `/health`'s handler is synchronous and will still hang if the event loop is starved (§5), so a passing healthcheck depends on fixing the churn.
- **Restart policy:** `ON_FAILURE` / max 10 is reasonable but, combined with a crash-on-error loop (H2), produces exactly the "unreachable after N restarts" end state. ARCHITECT should consider whether `uncaughtException`/`unhandledRejection` should always `process.exit` (`http-server-sdk.ts:548-556`) — exiting on a *recoverable* churn error converts a transient problem into downtime.
- **Session affinity / sticky routing:** If >1 replica, in-memory sessions (`session-manager-sdk.ts:34`) require sticky sessions or a shared store (the unused `REDIS_*` config). This is the most likely structural driver behind H1 and should be a primary ARCHITECT decision.

---

## 8. Open Questions / Secretary Request (pending at time of writing)

A context request was sent to the `secretary` for: (1) prior notes on the ~May 19 incident, (2) the MCP client identity and reconnect behavior, (3) whether the flood was steady vs bursty / whether the container was crash-restarting. **No reply had arrived at the time this document was staged.** If the secretary returns material context, it will most directly arbitrate H1 vs H2 (see §6 discriminator). ARCHITECT should treat the burst-vs-steady determination and the **replica count** as the two facts to confirm first.

Outstanding facts to confirm at runtime (cannot be done from sandbox):
1. Railway **replica count** for this service (drives H1's session-affinity sub-hypothesis).
2. Whether `REDIS_URL` is actually set in prod (config allows it; `loadConfig` treats it optional — `environment.ts:44`). If unset, sessions are purely in-memory.
3. Log timeline shape (§6 discriminator) and presence of restart/deploy events around the incident.
4. Whether the client sends `DELETE /mcp` per cycle, or drops the SSE stream.

---

## 9. Recommendations for ARCHITECT (non-binding; investigation-only phase)

1. **Fix the churn first, not the logs.** Treat log-volume reduction as a secondary guardrail, not the remedy.
2. **Resolve session durability across replicas/restarts** (H1): either enforce single-replica + sticky routing, or implement the already-scaffolded Redis-backed session store so a session survives replica changes and the client stops getting 404/400 → reconnect storms.
3. **Audit the crash path** (H2): make `uncaughtException`/`unhandledRejection` discriminate recoverable churn errors from fatal ones rather than unconditionally exiting; surface the actual error that fires during churn.
4. **Remove the duplicate cleanup interval** (`http-server-sdk.ts:169` vs `session-manager-sdk.ts:41`) and add re-entrancy guarding to `cleanupStaleSessions` (H3 hygiene).
5. **Do NOT revert per-session McpServer** (commit `17283b1`) — but consider making per-session server creation cheaper (avoid full `registerAllTools` per session) to reduce churn CPU cost (§4 sub-finding).
6. **Add lightweight churn observability** (a session open/close counter + rate gauge on `/health`) so the steady-vs-burst question is answerable in-band next time.

---

## 10. Reasoning Chain (churn ranking ↔ evidence)

1. The flooding log pair is `Transport closed, cleaning up session` (`:282`) + `Session closed and removed` (`:123`).
2. Reading the SDK, `transport.onclose` (which logs `:282`) fires **only** from `transport.close()`, which the SDK calls on **DELETE** (`streamableHttp.js:434-435`) — never on ordinary POST/SSE request completion (`:373-407`).
3. Therefore the flood means sessions are being genuinely **terminated** at high rate, not merely served — which points to an external/structural trigger, not request volume.
4. The only code paths that terminate sessions are: client `DELETE`/dropped-SSE (→ H1), app crash-shutdown closing all sessions (→ H2), and the stale-session reaper (→ H3). Stateless teardown (H4) and `/mcp` healthchecks (H5) are falsified by code (`sessionIdGenerator` set; `healthcheckPath=/health`).
5. Among the three live paths, **H1 ranks highest** because (a) the observed pair matches DELETE/app-close exactly, (b) sessions are in-memory and unshared (`session-manager-sdk.ts:34`) with unused Redis scaffolding — a textbook setup for session-affinity loss → client reconnect storm, and (c) a continuous high-rate flood (vs periodic) is what a client loop produces.
6. **H2 ranks a strong second** because the restart policy + unconditional `process.exit` on uncaught errors can manufacture a bounded restart loop that ends in persistent unreachability — and it is *distinguishable from H1 by burst-vs-steady log shape + restart events*, which is the cheapest decisive evidence to collect.
7. **H3 ranks lowest of the live three** because the reaper's 60s cadence cannot alone sustain a continuous 500/sec flood, though its duplicate-interval defect is real and worth fixing.
8. The hang itself is explained by event-loop saturation from churn work + post-cap replica degradation (§5), **not** by synchronous logging — so the remedy is churn elimination, with log-volume reduction as a guardrail only.

---

## Consult Addendum (post-handoff)

> This section was appended **after** the team-lead accepted the HANDOFF (Task #8 remains completed). It is a consult refinement for the ARCHITECT, gathered from follow-up code re-reads and a context exchange with the `secretary`. **The original body (§1–§10) is frozen and unchanged.** Where this addendum sharpens or supersedes a body statement, it says so explicitly.

### A1. Redis is greenfield, not "scaffolding" (correction-of-record, supersedes §6 H1 / §7 wording)

§6 H1 and §7 described "unused Redis scaffolding." On re-inspection that overstates what exists. **Precise state:**

- The **only** Redis presence in the entire codebase is two env-var declarations: `REDIS_URL` (optional) and `REDIS_SESSION_PREFIX` (`src/config/environment.ts:44-45`), plus the Railway prod value `mcp:session:` (`railway.json:30`).
- **No Redis client library** in `package.json` (no `redis`, no `ioredis`).
- **Zero references** to Redis in `src/core/session-manager-sdk.ts` or anywhere else in `src/`.
- `SessionManager` is a **pure in-memory `Map`** (`session-manager-sdk.ts:34`) with **no store-abstraction seam** and no stubbed adapter. Its methods (`createSession`, `getSession`, `closeSession`, `updateSessionStatus`, `cleanupStaleSessions`) are synchronous and operate directly on the `Map`.

**ARCHITECT implication:** a shared session store is a **real refactor, not a wiring task.** It requires (1) adding a Redis client dependency, (2) introducing an **async store interface** behind the `SessionManager` API (the current synchronous signatures must become `Promise`-returning, which ripples into the call sites in `http-server-sdk.ts` that currently call `getSession`/`closeSession` synchronously), and (3) deciding what is actually shareable — `transport`, `mcpServer`, and `eventStore` are **live in-process objects** (`session-manager-sdk.ts:23-31`) and **cannot be serialized to Redis**. A shared store can hold session *metadata*/affinity, but the transport+McpServer must still live on the replica that owns the connection. This strongly implies **sticky routing by `Mcp-Session-Id`** is the more tractable fix than full session externalization. (Flag for ARCHITECT decision.)

### A2. Session-not-found response codes (detail behind §6 H1)

A client whose stored session ID no longer matches the serving replica can receive **three distinct rejections** — which one matters because client retry behavior may differ by status:

| Path | Status | JSON-RPC code | Message | Source |
|------|--------|---------------|---------|--------|
| App POST, unknown session **record** | 400 | -32000 | `Invalid or expired session ID` | `http-server-sdk.ts:223-231` |
| SDK `validateSession`, session-ID **mismatch** (non-init request) | 404 | -32001 | `Session not found` | `streamableHttp.js:484-494` |
| SDK `validateSession`, **header absent** | 400 | -32000 | `Bad Request: Mcp-Session-Id header is required` | `streamableHttp.js:461-471` |

**H1 relevance:** after a replica change or restart, the client's session ID is unknown to the new replica → 400/404 on `/mcp` → the client re-`initialize`s → reconnect storm. Whether a given client treats 400 vs 404 as "re-initialize" vs "hard fail" is a **client-behavior question** (see A4) and is not determinable from this repo.

### A3. Regression check — NEGATIVE result (both 17283b1 fixes intact)

The `secretary` raised a plausible regression hypothesis: the March hang-fix (`17283b1`) reversed an earlier **global-singleton McpServer** design, and the codebase has historically oscillated on this — so the May 19 recurrence might be a re-introduction of the singleton (or of the heartbeat-driven `lastActivity` leak). **Verified against current worktree code — FALSIFIED:**

- **Bug 2 (singleton McpServer that caused the original hang):** intact. `globalMCPServer` is assigned at `http-server-sdk.ts:160` but **read only** for `/health` display (`:441`, `:473`) and shutdown nulling (`:517`); it is **never reused to serve a session**. Each session gets a fresh `McpServer` from `createSessionMCPServer` (`:138-163`). The old `getOrCreateMCPServer` singleton function is **gone from `src/` entirely.**
- **Bug 1 (heartbeat updating `lastActivity` → zombie-session leak, the original "428 zombies"):** intact. `sendHeartbeat` (`session-manager-sdk.ts:127-143`) does **not** write `lastActivity`; the warning comment is present.

**ARCHITECT implication:** the May 19 recurrence is **not** a straightforward revert of `17283b1`. This *removes* "the old in-process leak came back" from contention and further concentrates probability on **H1 (client/affinity reconnect loop)** and **H2 (crash loop)**.

### A4. Two runtime disambiguators (both answerable from the existing May-19 Railway logs)

Neither requires reaching the (unreachable) server — both are extractable from the log history around the incident:

1. **Client identity (resolves §8 open-question #4):** the **`user-agent` field is captured** on requests. The Railway log `user-agent` definitively distinguishes the **claude.ai web connector** vs **Claude Desktop**. (Code only *hints* Desktop via the startup string at `http-server-sdk.ts:491`; it does not branch on client type.) Knowing the client narrows expected reconnect behavior and the 400-vs-404 retry question (A2).
2. **Crash vs live-loop (the decisive H2-vs-H1 test):** in the Railway timeline —
   - **Logs stop entirely + a restart/deploy event appears → crash/OOM (H2).**
   - **Logs keep flowing at a steady ~500/sec (rate-capped) with no restart event → live churn loop (H1).**
   This is the single cleanest discriminator and complements the burst-vs-steady shape analysis in §6.

### A5. `docs/session-stability-improvements.md` is superseded — historical only

That document (present in the worktree, ~9.1K) describes the **earlier global-singleton McpServer design** (`getOrCreateMCPServer` reusing `globalMCPServer`) as a "fix" for duplicate tool registration. **That singleton pattern is exactly what commit `17283b1` later identified as the hang *cause* and reversed** (see A3). ARCHITECT should read it for history but must **not** treat its singleton recommendation as current or desirable. Recommend a one-line "Superseded by 17283b1 (per-session McpServer)" banner if that doc is touched during ARCHITECT.

### A6. Secretary memory note

`pact-memory` has **zero entries** for this project, and there is **no committed in-repo record** of the May 19 incident specifically (no doc/git reference to "11218", "500 logs/sec", or "unreachable"). The incident lives only in Railway logs. The strongest in-repo prior art is the March hang-fix trio: `17283b1` (per-session McpServer + heartbeat-leak fix) → `72e1f4c` (`MAX_SESSIONS=100` cap, security middleware) → `1600e6a` (`SessionManager` extraction, `EnhancedEventStore.cleanup()`, periodic `cleanupStaleSessions()`, SIGTERM drain).
