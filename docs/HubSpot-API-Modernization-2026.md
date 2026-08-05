# HubSpot API Modernization — August 2026

Research findings and the changes made in response, covering the HubSpot platform
changes since this server was written and the addition of custom object support.

## 1. Research findings

### 1.1 Date-based API versioning (announced 2026-03-30)

HubSpot replaced numeric API versions with a date-based scheme:

```
old:  /crm/v3/objects/contacts
new:  /crm/objects/2026-03/contacts
```

The general form is `/{api-name}/YYYY-MM/{resource}`.

| Property | Value |
|----------|-------|
| Release cadence | Twice a year — March and September |
| Support window | 18 months per release |
| During support | Bug fixes and security patches only |
| v4 APIs | Supported until **March 2027** |
| v1–v3 APIs | Still functional; sunset timeline not yet announced |
| `/2025-09/` CRM APIs | Supported until the `/2027-03/` release |

**This is a migration with a deadline, not an outage.** Nothing in this codebase
broke. But the numeric versions now have a finite life, and the `/2026-03/`
release is what new work should target.

### 1.2 Client library drift

`@hubspot/api-client` was pinned at **9.1.1** (June 2023). Current is **14.0.1**
(July 2026) — five major versions of accumulated breaking changes.

### 1.3 Contact Lists v1 sunset — not applicable

The v1 Contact Lists API sunset on **2026-04-30** and now returns HTTP 404. This
server was already on the modern `/crm/v3/lists` API, so no action was needed.
Worth recording explicitly so the question isn't re-investigated later.

### 1.4 CRM Search API rate limit

The search API is capped at roughly **4 requests/second shared across the entire
portal** — not per object type. This server calls `searchApi.doSearch` from 19
sites. Not addressed in this work, but it is the most likely next bottleneck and
is called out in the `searchRecords` tool description so callers batch rather
than loop.

### 1.5 Custom objects

Entirely absent from the codebase before this work — no schemas endpoint and no
`objectTypeId`-driven record operations.

## 2. Changes made

### 2.1 SDK upgrade: 9.1.1 → 14.0.1

Node engine was already compatible (v14 requires ≥22; `package.json` requires ≥24).

Breaking changes that actually landed on this codebase:

| Version | Change | Fix |
|---------|--------|-----|
| v11 | `PublicObjectSearchRequest.after` `number` → `string` | 15 sites now pass `'0'` |
| v13 | Each codegen module declares its own nominally-typed `FilterOperatorEnum` | Bare `'EQ'` / `'CONTAINS_TOKEN'` literals replaced with enum members, aliased per object type in `hubspot-client.ts` |
| v13 | `AssociationSpec.associationCategory` now a required enum | `notes.service.ts` uses `AssociationSpecAssociationCategoryEnum` |
| v14 | `node-fetch` → native `fetch` | Verified every raw `apiRequest` consumer; all use `.json()`, which native `Response` provides |

The upgrade also removed four `as any` casts in the contacts search path, which
the new enums made unnecessary.

**Two pre-existing bugs surfaced while verifying the fetch change.** Both
`AssociationsService.listAssociations` and `HubspotApiClient.listAssociations`
read `.results` directly off the `Response` object without calling `.json()`,
so association listing always returned an empty array. These were broken under
node-fetch too — not regressions from the upgrade — and are now fixed.

### 2.2 Centralized endpoint versions — `src/core/api-version.ts`

All 43 raw endpoint literals were replaced with builders from one module, so the
version segment lives in exactly one place.

**This is deliberately not a blanket migration to date-based paths.** The SDK
hardcodes `v3`/`v4` internally, so SDK-routed calls cannot move at all, and a
family is only flipped once a date-based path has been confirmed against a live
portal. Each family is pinned to the version it is known to work on:

| Family | Pinned | Rationale |
|--------|--------|-----------|
| Object schemas | `2026-03` | Date-based path confirmed in HubSpot docs |
| CRM objects | `2026-03` | Verified live 2026-08-05 — identical payload to the v3 path |
| CRM properties | `2026-03` | Verified live 2026-08-05 — same 531 contact properties as v3, field for field |
| CRM associations | `v4` | Supported until March 2027; v4 is current, nothing to migrate to |
| CRM lists | `v3` | Already the modern Lists API |
| Marketing emails | `v3` | Date-based path unverified |

The two schemes place the version segment **in different positions** —
`/crm/v3/objects/contacts` versus `/crm/objects/2026-03/contacts`. The path
builders therefore switch shape based on the version's form rather than
substituting a string; a naive substitution would produce the nonexistent
`/crm/objects/v3/contacts`.

`HUBSPOT_API_VERSION` overrides the date-based version. Setting it to `v3` yields
genuinely valid numeric URLs (`/crm-object-schemas/v3/schemas`,
`/crm/v3/properties/contacts`) — so a bad date-based release can be rolled back
via config alone. `src/core/__tests__/api-version.test.ts` pins that rollback
shape, since it is otherwise only exercised in an incident.

**Migrating a family is evidence-driven, not guesswork.** Run:

```bash
npm run probe:api-versions
```

It issues read-only GETs against both the pinned and candidate date-based path
for every family and reports which resolve. A 404 means the path is not served; a
403 means it routed fine but the token lacks scope. Flip only what returns
something other than 404.

Behaviour-neutrality of the retrofit is asserted in
`src/core/__tests__/api-version.test.ts`, which checks every builder reproduces
the exact legacy string.

### 2.3 New `CustomObjects` BCP

`src/bcps/CustomObjects/` — 13 tools across two halves.

**Schema operations** use raw `apiRequest` against
`/crm-object-schemas/2026-03/schemas` (no SDK client exists for this API):
`listSchemas`, `getSchema`, `createSchema`, `updateSchema`, `deleteSchema`.

**Record operations** go through `client.crm.objects.*`, which already accepts an
`objectType` argument and works with custom `2-XXXXXXX` IDs: `createRecord`,
`getRecord`, `updateRecord`, `deleteRecord`, `listRecords`, `searchRecords`,
`batchCreateRecords`, `batchReadRecords`.

Design decisions worth knowing:

- **`deleteSchema` reads before it deletes.** It requires `confirm: true` plus a
  `confirmName` matching the schema's internal name, verified against a live
  read. A hallucinated or stale `objectTypeId` therefore produces a validation
  error rather than destroying an object type portal-wide.
- **Schema references are validated client-side.** HubSpot rejects
  `primaryDisplayProperty` / `requiredProperties` / `searchableProperties` that
  name undefined properties, but its error does not say which one. `createSchema`
  checks this first and names the offender.
- **The 100-input batch cap is enforced before the request.** The API returns an
  opaque 400 otherwise.
- **Ambiguous operation aliases resolve to records.** `create`, `get`, `update`,
  `delete` map to the *record* operations, because record writes are routine and
  schema writes are portal-wide.

### 2.4 Context provider

`CustomObjectSchemaContextProvider` fetches the portal's object types at startup
so `hubspot_getTools` presents real `objectTypeId` values as enum options instead
of leaving a caller to invent one.

Unlike `DealPipelineContextProvider` it is **optional** (`isRequired()` returns
false) — a portal with no custom objects, or a token without
`crm.schemas.custom.read`, must not prevent the other twelve domains from
starting.

## 3. Verification

| Check | Result |
|-------|--------|
| `npx tsc --noEmit` | 0 errors |
| Full suite vs. pre-change baseline | Identical — 37 failed (same 6 suites), 243 passed |
| New tests (`CustomObjects`, `api-version`) | 77 passing |
| Path builders reproduce legacy strings | 22/22 exact match at retrofit time |
| `lists.service.test.ts` (asserts exact API paths) | Still passing after retrofit |
| BCP wiring, delete guardrail, batch cap | Verified end to end via the delegator |
| **Live portal** — every raw-`apiRequest` consumer | Properties, Lists, Associations, Emails, CustomObjects schemas all return real parsed data |
| **Live portal** — date-based vs. numeric paths | Identical payloads; bogus versions (`1999-01`, `banana`) 404 |

### 3.1 Live-portal verification (2026-08-05, portal 6389588)

The v14 swap from `node-fetch` to native `fetch` was the highest-risk item in this
work, because it changes the object every raw `apiRequest` consumer parses and
`tsc` cannot see the difference. Each consumer was therefore exercised against a
real portal rather than only type-checked. All returned real, parsed data.

The full write cycle — `createSchema` → `getSchema` → `updateSchema` →
`createRecord` → `updateRecord` → `getRecord` by `idProperty` →
`batchCreateRecords` → `batchReadRecords` → `listRecords` → `searchRecords` →
delete guardrails → `deleteRecord` ×3 → hard `deleteSchema` → portal-clean
verification — **passes 20/20** against a throwaway object type, which is created
and fully purged by the run. Confirmed independently of this codebase afterwards
that no live or archived debris remains.

That exercise found three defects that mocked tests could not have caught:

**`client.apiRequest` resolves on 4xx/5xx instead of rejecting.** A 403 came back
as a resolved response whose body was then parsed as if it were a schema, so
`createSchema` reported success with `objectTypeId: undefined` instead of
reporting the missing scope. `deleteSchema` was worse — it discarded the response
entirely, so a delete HubSpot *refused* (it rejects one while records still
reference the type) also reported success. Every schema call now inspects
`response.ok` and raises a `BcpError` carrying the API's own message, status and
`requiredGranularScopes` list. The unit-test helper that models an `apiRequest`
response gained `ok`/`status` for the same reason — without them the mock could
not express failure at all.

**`?archived=true` purges an already-archived type — it is not a "delete
harder" flag.** `deleteSchema(hardDelete: true)` originally sent a single
`DELETE /schemas/{id}?archived=true`, which can never succeed against a live
type: HubSpot answers *"Couldn't find soft-deleted object type(s)"*, because the
flag **selects** an archived type to purge rather than changing how the delete
behaves. A permanent delete is necessarily two calls — archive, then purge — and
that is what the method now does. A failure between the two is reported
distinguishably, since it leaves the type gone but its name still reserved.

This defect was masked by the first one: with a `?archived=true`-only delete and
no status check, `deleteSchema` reported success for a delete that had not
happened. It surfaced the moment errors started propagating.

**A note on scopes.** The first live run used a token without
`crm.schemas.custom.read` / `crm.schemas.custom.write`, which is what exposed
defect #1. Once those were granted (verified via
`/oauth/v2/private-apps/get/access-token-info`), the full cycle ran. Schema
operations need all four of `crm.schemas.custom.*` and `crm.objects.custom.*`.

### Baseline note

This repo carries a pre-existing jest configuration defect: the test run picks up
`.history/`, `build/` and `temp-unpack/` directories, producing 41 failed suites
and 37 failed tests that have nothing to do with `src/`. The real `src/` and
`tests/` picture is 7 suites passing and 6 failing, all pre-existing.

**The acceptance gate for this work was "no new failures vs. baseline", not "all
green"** — a naive all-green gate would falsely block correct changes. Fixing the
jest `testPathIgnorePatterns` is worthwhile but out of scope here.

## 4. Not done / follow-ups

- **`.env.example` is missing `HUBSPOT_API_VERSION=2026-03`** under its
  `# HubSpot Configuration` section — the file is blocked by this environment's
  permission settings, so it needs adding by hand. The custom object *scopes* do
  not belong there: they are configured on the HubSpot private app, not set as
  environment variables, and `.env.example` is a plain `KEY=value` template.
  `README.md` is the right home for them and already lists them.
- **Association operations on custom objects are unverified.** `associatedObjects`
  at schema-creation time and `createSchemaAssociation` were not exercised by the
  live cycle; only schema and record CRUD, search and batch were.
- **Search API rate limiting** (~4 req/s portal-wide) is unaddressed across the
  19 existing `doSearch` call sites.
- **Jest picks up `.history/` and `build/`**, inflating the failure count and
  slowing every run.

## Sources

- [Introducing date-based API versioning](https://developers.hubspot.com/changelog/introducing-date-based-api-versioning)
- [HubSpot Developer Changelog — API](https://developers.hubspot.com/changelog/tag/api)
- [Schemas API guide](https://developers.hubspot.com/docs/api-reference/latest/crm/objects/schemas/guide)
- [Custom object records API guide](https://developers.hubspot.com/docs/api-reference/crm-custom-objects-v3/guide)
- [hubspot-api-nodejs CHANGELOG](https://github.com/HubSpot/hubspot-api-nodejs/blob/master/CHANGELOG.md)
- [API usage guidelines and limits](https://developers.hubspot.com/docs/developer-tooling/platform/usage-guidelines)
