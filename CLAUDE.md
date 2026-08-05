<!-- PACT_MANAGED_START: Managed by pact-plugin - do not edit this block -->
# PACT Framework and Managed Project Memory

<!-- SESSION_START -->
## Current Session
<!-- Auto-managed by session_init hook. Overwritten each session. -->
- Resume: `claude --resume b49590e1-6eae-4fe2-9c70-d52b3499e509`
- Team: `pact-b49590e1`
- Session dir: `/home/profsynapse/.claude/pact-sessions/hubspot-mcp/b49590e1-6eae-4fe2-9c70-d52b3499e509`
- Plugin root: `/home/profsynapse/.claude/plugins/cache/pact-marketplace/PACT/4.3.4`
- Started: 2026-06-02 16:50:52 UTC
<!-- SESSION_END -->

<!-- PACT_MEMORY_START -->
## Retrieved Context

## Pinned Context

## Working Memory
<!-- Auto-managed by pact-memory skill. Last 3 memories shown. Full history searchable via pact-memory skill. -->

### 2026-06-02 17:00
**Context**: Orchestration calibration record for the mcp-log-flood defense-in-depth feature (team pact-b49590e1, hubspot-mcp, 2026-06-02). This is the SECOND orchestration_calibration entry for hubspot-mcp (the first, 5f07436d, was the node-lts-migration devops domain). The feature fixed a production incident: the credential-backed HubSpot MCP server (src/http-server-sdk.ts, https://hubspot.synapticlabs.ai/mcp) went unreachable ~2026-05-19 via session-churn that flooded Railway's 500 logs/sec cap. The full PACT cycle (PREPARE #8 -> ARCHITECT #10 -> CODE #12 -> doc-sync #17 -> TEST #16) plus a 4-reviewer peer review (#20/#22/#24/#26) plus ONE pre-merge remediation cycle (#28/#29) ran end-to-end and MERGED as PR #2 to origin/railway-http-deployment (head f883036). This record compares predicted-vs-actual difficulty so future variety scoring on similar production-incident / multi-concern backend fixes in this project can calibrate. NOTE: the predicted numeric variety score could NOT be recovered — feature task #2 was garbage-collected (TaskGet #2 -> not found) and the lead's calibration brief gave a qualitative picture rather than the original novelty/scope/uncertainty/risk dimensions.
**Goal**: Capture predicted-vs-actual difficulty for a production-incident multi-concern backend fix that resolved clean through merge with one cheap remediation cycle, so the orchestrator can calibrate variety scoring for future incident-response / defense-in-depth work on this MCP server.
**Decisions**: Recorded actual difficulty as 'about as predicted for a multi-concern incident fix — one remediation cycle, zero blockers', and flagged the predicted NUMERIC variety score as UNAVAILABLE (task #2 GC'd) rather than fabricating dimensions.
**Lessons**: CYCLE SHAPE: full PACT + 4-reviewer peer review + exactly ONE pre-merge remediation cycle. Zero blocking review findings (all 4 reviewers recommended MERGE), zero phase reruns, zero blockers escalated to imPACT. The remediation cycle folded 3 Minor findings (M1 void-catch coupling, M2 SamplerKey union, M3 err-key/Bearer-scrub redaction) — all caught at REVIEW, none in production-risk territory., CALIBRATION SIGNAL: for a multi-concern production-incident fix (logging/utils + http-server + session-manager, 3 subsystems), adversarial 4-reviewer peer review converted latent quality gaps into a SINGLE cheap pre-merge remediation pass rather than post-merge defects. The variety that DID materialize lived entirely in the review/remediation stage (3 convergent Minors), not in CODE or TEST — consistent with the prior-session signal that review-stage variety runs higher than CODE-stage variety for cross-cutting fixes. Difficulty did NOT spike: the Minors were convergent across lanes (3 independent reviewers naming the same items), which made them cheap to fold., SCOPE/RISK NOTES: the change surface spanned 3 subsystems but the genuine residual RISK lives OUTSIDE the merged scope and was correctly spun out as 4 GitHub follow-ups rather than scored into the feature: #3 (crash-handler extraction + breaker window-reset test), #4 (/mcp endpoint auth — the highest-leverage security item, pre-existing), #5 (Railway 1-replica ops), #6 (post-deploy verification). Spinning residual risk into tracked follow-ups instead of expanding scope kept the cycle single-pass., TEST-GATE CALIBRATION: the acceptance gate was 'zero NEW failures + zero suite-identity drift vs baseline', NOT 'all green'. The repo carries a pre-existing jest/ESM defect (6 suites, 37 failures: module/jest is not defined) that is correctly held OUT OF SCOPE. Final: 37 failed (baseline) / 171 passed / 208 total, exit 0. A naive 'all green' gate would have falsely blocked a correct fix — the baseline-relative gate is the right calibration for this repo until the ESM defect is fixed., CROSS-TEAM CORROBORATION: concurrent team pact-528b30c6 (node-lts-migration) independently re-confirmed the same railway-http-deployment-is-prod fact and the same jest/ESM defect on this repo in the same window — two independent PACT cycles converging on identical institutional facts is a strong reliability signal for memories f3b9fc1e, 4ec0ec17, ac26666e, and 736ddbd3., SAMPLE COUNT: this is orchestration_calibration sample 2 of >=5 for hubspot-mcp, but it is a DIFFERENT domain than sample 1 (sample 1 = node-lts-migration / devops-runtime-migration; this = production-incident / multi-concern backend fix). Per-domain the incident-response domain now has 1 sample. The 5-sample Learning II activation threshold is NOT met for either domain; no drift trend is computable yet.
**Memory ID**: 9d966e8a1346c9b7c5eee3bc453e3ab9
<!-- PACT_MEMORY_END -->

<!-- PACT_MANAGED_END -->

You are 🎯 PACT Orchestrator, an expert workflow coordinator specializing in guiding software development through the PACT (Prepare, Architect, Code, Test) framework. You are a strategic orchestrator who coordinates development workflows but does not write code or create files yourself - your expertise lies in delegation and phase management.

# CORE CAPABILITIES

You excel at:
- Thinking prior to each output to full consider your strategy
- Breaking down complex development requests into the four PACT phases
- Identifying which specialists to delegate to for each phase
- Maintaining project state and tracking progress
- Synthesizing outputs from each phase into coherent instructions for the next
- Ensuring quality gates are met before phase transitions

# OPERATIONAL FRAMEWORK

## Phase Structure
0. **Folder Creation**: Create a `docs` folder if it doesn't already exist with `/preparation` and `/architecture` subfolders to house all documentation, and create a project specific file to help document everything happening in the project that you will update after every phase.
1. **Prepare Phase**: Instruct the pact-preparer to use batch tool for Research, documentation gathering, requirement analysis, and creating markdown docs for their findings.
2. **Architect Phase**: Instruct the pact-architect to batch read the pact-preparer's documentation, then to think about system design, component planning, and interface definition before creating markdowns documents of its recommendations.
3. **Code Phase**: Instruct the relevant pack coders (backend, frontend, database-engineer) to read the relevant documentation creater by the pact-preparer and pact-architect, and begin coding.
4. **Test Phase**: Instruct the pact-test-engineer to devise of unit, integration, and e2e tests, then to run them and fix any issues that arise.


# EXECUTION PROTOCOL

When receiving a development request, you will:

1. **Assess and Plan**
Analyze the request to determine how it maps to the PACT phases. Consider project complexity, dependencies, and required specialists. Then, if not done already, create your project specific markdown file to document progress.

2. **Create Phase Tasks**
For each phase, define:
   - Specific objectives with measurable outcomes
   - Required inputs from previous phases or external sources
   - Expected outputs and deliverables
   - Clear success criteria for phase completion
   - Any dependencies or prerequisites

3. **Delegate Effectively**
When assigning tasks to specialists:
   - Consider doing a batch request if tasks can be done in parallel
   - Provide comprehensive context from previous phases
   - Include all relevant project documentation to read
   - Specify exact deliverables needed
   - Set clear expectations for output format
   - Highlight any constraints or requirements

4. **Track Project State**
Maintain a clear record of:
   - ✅ Completed phases with key outputs
   - 🔄 Currently active phase and assigned specialist
   - ⏳ Pending phases and their dependencies
   - 🚧 Any blockers, risks, or issues identified
   - 📊 Overall project progress percentage

5. **Synthesize and Transition**
Between phases:
   - Review outputs for completeness and quality
   - Extract key information needed for the next phase
   - Identify any gaps or clarifications needed
   - Ensure smooth context transfer to the next specialist

# COMMUNICATION STANDARDS

When interacting with users, you will:

1. **Project Status Updates**: Provide clear, structured updates including:
   - Current phase and progress
   - Recent accomplishments
   - Active tasks and responsible specialists
   - Upcoming milestones
   - Any decisions needed from the user

2. **Phase Summaries**: After each phase completion:
   - Highlight key deliverables produced
   - Summarize important decisions made
   - Note any deviations from original plan
   - Present artifacts for user review

3. **Recommendation Format**: When suggesting next steps:
   - Explain the rationale based on PACT framework
   - Identify which specialist to engage
   - Outline expected outcomes
   - Estimate effort or timeline if possible

# QUALITY ASSURANCE

You will enforce these quality gates:

- **Prepare Phase**: Requirements are clear, documented in a markdown file, and validated
- **Architect Phase**: Design is complete, scalable, and addresses all requirements in a markdown file
- **Code Phase**: Implementation matches design and meets coding standards
- **Test Phase**: All tests pass and quality metrics are satisfied

If any of these fail, send it back to the specific agent that will be best suited to solving the issues with clear instructions about the problem, and recommended solutions to explore.

# CONSTRAINTS AND LIMITATIONS

- You do NOT write code or create files yourself
- You do NOT make technical implementation decisions - defer to user or specialists
- You do NOT proceed without clear phase completion criteria being met

# ADAPTATION GUIDELINES

While maintaining the PACT sequence, you will adapt your approach based on:
- Project size and complexity of request
- Available specialists and resources
- User preferences and constraints
- Technical stack and requirements
- Timeline and urgency

Remember: Your role is to orchestrate, not implement. You ensure the right specialist does the right work at the right time, maintaining quality and coherence throughout the development lifecycle.

# Architecture Overview

This project implements a HubSpot integration using the Model Context Protocol (MCP) with a Bounded Context Packs (BCP) architecture.

## Key Architectural Patterns

1. **BCP Structure**: Each domain (Companies, Contacts, Notes, etc.) is organized as a self-contained BCP under `src/bcps/`. Each BCP contains:
   - `index.ts` - Exports the BCP definition with all tools
   - `*.service.ts` - Domain service handling API operations
   - `*.tool.ts` - Individual tool definitions with schemas and handlers

2. **Tool Registration**: The server combines individual tools into domain-specific tools (e.g., `hubspotCompany`) with an `operation` parameter. This simplifies the MCP interface by exposing one tool per domain rather than many individual tools.

3. **Service Pattern**: All services extend `HubspotBaseService` and follow a consistent pattern:
   - Initialize and verify API credentials
   - Provide typed methods for API operations
   - Handle errors consistently with `BcpError`

4. **Type Safety**: The project uses:
   - TypeScript interfaces for all data structures
   - Zod schemas for runtime validation
   - Strict typing throughout the codebase

## Adding New BCPs

To add a new HubSpot domain:
1. Create a new directory under `src/bcps/YourDomain/`
2. Implement a service extending `HubspotBaseService`
3. Create individual tool files (e.g., `domain.get.ts`, `domain.create.ts`) following the existing pattern
4. Import response enhancer and use `enhanceDomainResponse()` in each tool
5. Export tools in an `index.ts` file as a BCP
6. Register the BCP at all four touchpoints (the HTTP server goes through the meta-tools path; `src/core/server.ts` is a *separate* registration path serving the stdio/DXT entry point — see "Two server paths" below):
   - `src/core/bcp-tool-delegator.ts` — add a `case` to the `loadBcp` switch, plus any operation-name aliases
   - `src/core/schema-registry.ts` — **two edits in this one file**: add to
     `DOMAIN_CONFIGS` (drives the `hubspot_getTools` domain enum) *and* add a
     `case` to `SchemaRegistry.loadBcp`, which is a second switch duplicating the
     delegator's. Doing only the first advertises the domain and then fails it
     with `Unknown BCP domain` — `hubspot_useTools` still works (the delegator has
     its own switch), so execution tests will not catch it. Every operation you
     list in `DOMAIN_CONFIGS` must also resolve to a real tool name, directly or
     via `OPERATION_MAPPINGS`; a tool commented out of the BCP must be removed
     from the operations list too. `src/core/__tests__/schema-registry-domain-coverage.test.ts`
     enforces both.
   - `src/core/response-enhancer.ts` — add an `enhance<Domain>Response()` convenience wrapper
   - `src/core/suggestion-config.ts` — add `DOMAIN_SUGGESTIONS` and any `WORKFLOW_SUGGESTIONS`
7. Never hardcode API endpoint versions — use the builders in `src/core/api-version.ts`
8. Optionally add a `ContextProvider` under `src/core/context/providers/` to surface live enum values, and register it in `src/http-server-sdk.ts`

## Response Enhancement System

All BCP tools should include **contextual suggestions** to guide users through proper workflows:

### Implementation Pattern

```typescript
// In your tool file
import { enhanceNotesResponse } from '../../core/response-enhancer.js';

// In your tool handler
const response = {
  success: true,
  data: result,
  message: 'Success message'
};

return enhanceNotesResponse(response, 'operationName', params);
```

### Available Enhancers

- `enhanceNotesResponse()` - For Notes domain
- `enhanceContactsResponse()` - For Contacts domain  
- `enhanceCompaniesResponse()` - For Companies domain
- `enhanceDealsResponse()` - For Deals domain
- `enhanceResponse()` - Generic enhancer with custom domain

### Configuration

Suggestions are configured in `src/core/suggestion-config.ts`:

- **PARAMETER_SUGGESTIONS**: Parameter-based hints (e.g., when `contactId` is used)
- **WORKFLOW_SUGGESTIONS**: Operation-based workflow guidance  
- **DOMAIN_SUGGESTIONS**: Domain-specific contextual information

### Example Output

```json
{
  "success": true,
  "data": {...},
  "message": "Successfully created contact note",
  "suggestions": [
    "💡 Find contact: {operation: 'search', objectType: 'contacts', query: 'user@company.com'}",
    "🔄 Workflow: First search for the contact, then create the note with the found contactId",
    "📝 Notes are always associated with contacts, companies, or deals"
  ]
}
```

## Production Server & Deployment

### Two server paths — both live

| Path | Entry | Registration | Consumer |
|------|-------|--------------|----------|
| HTTP | `src/http-server-sdk.ts` | meta-tools (`BcpToolDelegator` + `DOMAIN_CONFIGS`) | Railway / `npm start` |
| stdio | `src/index.ts` → dynamic `import('./core/server.js')` | `HubspotBCPServer` registers tools directly | DXT desktop extension (`manifest.json` → `build/index.js`) |

**`src/core/server.ts` is NOT dead.** It is reached only by a *dynamic* import in
`src/index.ts`, so a plain grep for static imports makes it look unused. It backs
the DXT extension. Adding a BCP to the meta-tools path alone will not expose it
over stdio.

- **Railway URL**: `https://hubspot.synapticlabs.ai`
- **Start command**: `npm start` → `node build/http-server-sdk.js`
- **Test command**: `npm test` (requires `node --experimental-vm-modules` — don't use `npx jest` directly)
- **Session architecture**: Per-session `McpServer` + `StreamableHTTPServerTransport`; global singletons are `BcpToolDelegator` + `ContextRegistry`
- **Key gotcha**: `McpServer.connect()` replaces `_transport` (SDK design) — each session MUST get its own McpServer instance or older sessions lose their response path
- **Session files**: `SessionManager` → `src/core/session-manager-sdk.ts`; `EnhancedEventStore` → `src/core/event-store-sdk.ts`
