/**
 * HubSpot API Endpoint Versions
 * Location: src/core/api-version.ts
 *
 * Single source of truth for the version segment of every raw HubSpot endpoint
 * this server calls via `client.apiRequest(...)`.
 *
 * Used by:
 * - src/bcps/Lists/lists.service.ts
 * - src/bcps/Properties/properties.service.ts
 * - src/bcps/Emails/emails.service.ts
 * - src/bcps/Associations/associations.service.ts
 * - src/bcps/Notes/notes.service.ts
 * - src/bcps/CustomObjects/customObjects.service.ts
 * - src/core/hubspot-client.ts, src/core/base-service.ts
 *
 * ## Why this exists
 *
 * In March 2026 HubSpot replaced numeric API versions (v1/v2/v3/v4) with a
 * date-based scheme, `/{api-name}/YYYY-MM/{resource}`. Releases ship twice a
 * year (March and September) and each is supported for 18 months. The numeric
 * versions still work — v4 is supported until March 2027, and the v1–v3
 * timeline has not been announced — so this is a migration with a deadline,
 * not an outage.
 *
 * Rather than migrate every endpoint blind, each API family is pinned here
 * with the version it is *known* to work on. Migrating a family becomes a
 * one-line change in this file instead of a hunt through the services.
 *
 * ## Version map
 *
 * | Family              | Pinned    | Notes                                          |
 * |---------------------|-----------|------------------------------------------------|
 * | Object schemas      | `2026-03` | Date-based path confirmed in HubSpot docs.      |
 * | CRM objects         | `2026-03` | Verified live 2026-08-05 against portal 6389588 |
 * |                     |           | — identical payload to the v3 path.             |
 * | CRM properties      | `2026-03` | Verified live 2026-08-05 — same 531 properties  |
 * |                     |           | as the v3 path, field for field.                |
 * | CRM associations    | `v4`      | Supported until March 2027. Left pinned: v4 is  |
 * |                     |           | current, so there is nothing to migrate to yet. |
 * | CRM lists           | `v3`      | Already the modern Lists API — the v1 Contact   |
 * |                     |           | Lists API sunset on 2026-04-30 and is unused.   |
 * | Marketing emails    | `v3`      | Date-based path unverified.                     |
 *
 * Families marked "unverified" are deliberately left on their numeric version.
 * Run `npm run probe:api-versions` (src/scripts/probe-api-versions.ts) against a
 * real portal to find out which date-based paths resolve before flipping one.
 *
 * ## The two schemes place the version differently
 *
 * Numeric paths are `/crm/v3/objects/contacts`; date-based paths are
 * `/crm/objects/2026-03/contacts` — the segment moved. So a family cannot be
 * rolled back by string substitution alone, and the builders below switch shape
 * on the version's form. Setting `HUBSPOT_API_VERSION=v3` therefore produces
 * genuinely valid v3 URLs rather than a nonexistent `/crm/objects/v3/contacts`.
 */

/**
 * The date-based release used for APIs already migrated to the `YYYY-MM` scheme.
 *
 * Override with the `HUBSPOT_API_VERSION` env var. This is the rollback lever:
 * setting it to `v3` yields `/crm-object-schemas/v3/schemas`, which is still a
 * valid path, so a bad date-based release can be backed out via config alone.
 */
export const HUBSPOT_DATE_VERSION: string =
  process.env.HUBSPOT_API_VERSION?.trim() || '2026-03';

/**
 * Version segment pinned per API family. See the table above before changing one.
 */
export const ENDPOINT_VERSIONS = {
  objectSchemas: HUBSPOT_DATE_VERSION,
  crmObjects: HUBSPOT_DATE_VERSION,
  crmAssociations: 'v4',
  crmProperties: HUBSPOT_DATE_VERSION,
  crmLists: 'v3',
  marketingEmails: 'v3'
} as const;

/**
 * True for a `YYYY-MM` release identifier, false for `v3`/`v4`.
 *
 * This is what selects the URL shape — see the note in the header about the
 * version segment sitting in different positions in the two schemes.
 */
const isDateVersion = (version: string): boolean => /^\d{4}-\d{2}$/.test(version);

/**
 * Builds a `/crm/...` path under whichever scheme `version` belongs to.
 *
 * date-based -> `/crm/{resource}/{version}/{rest}`
 * numeric    -> `/crm/{version}/{resource}/{rest}`
 */
const crmPath = (version: string, resource: string, rest: string, suffix: string): string => {
  const head = isDateVersion(version)
    ? `/crm/${resource}/${version}`
    : `/crm/${version}/${resource}`;
  return `${head}${rest ? `/${rest}` : ''}${suffix}`;
};

/**
 * Object schemas API — custom object type definitions.
 * `objectSchemasPath()` -> `/crm-object-schemas/2026-03/schemas`
 * `objectSchemasPath('/2-12345')` -> `/crm-object-schemas/2026-03/schemas/2-12345`
 */
export const objectSchemasPath = (suffix: string = ''): string =>
  `/crm-object-schemas/${ENDPOINT_VERSIONS.objectSchemas}/schemas${suffix}`;

/**
 * CRM object records.
 * `crmObjectsPath('contacts')` -> `/crm/objects/2026-03/contacts`
 * `crmObjectsPath('2-12345', '/batch/read')` -> `/crm/objects/2026-03/2-12345/batch/read`
 *
 * Note the SDK hardcodes v3 for the calls it routes itself, so SDK-based and raw
 * calls now hit different versions of the same API. Verified live on 2026-08-05
 * that both return the same payload.
 */
export const crmObjectsPath = (objectType: string, suffix: string = ''): string =>
  crmPath(ENDPOINT_VERSIONS.crmObjects, 'objects', objectType, suffix);

/**
 * Associations hanging off a specific record.
 * `objectAssociationsPath('contacts', '123', '/companies?limit=50')`
 *   -> `/crm/v4/objects/contacts/123/associations/companies?limit=50`
 */
export const objectAssociationsPath = (
  fromObjectType: string,
  fromObjectId: string,
  suffix: string = ''
): string =>
  crmPath(
    ENDPOINT_VERSIONS.crmAssociations,
    'objects',
    `${fromObjectType}/${fromObjectId}/associations`,
    suffix
  );

/**
 * Association definitions and batch operations between two object types.
 * `associationTypePath('contacts', 'companies', '/batch/create')`
 *   -> `/crm/v4/associations/contacts/companies/batch/create`
 */
export const associationTypePath = (
  fromObjectType: string,
  toObjectType: string,
  suffix: string = ''
): string =>
  crmPath(
    ENDPOINT_VERSIONS.crmAssociations,
    'associations',
    `${fromObjectType}/${toObjectType}`,
    suffix
  );

/**
 * Property definitions and property groups.
 * `propertiesPath('contacts', '/groups')` -> `/crm/properties/2026-03/contacts/groups`
 */
export const propertiesPath = (objectType: string, suffix: string = ''): string =>
  crmPath(ENDPOINT_VERSIONS.crmProperties, 'properties', objectType, suffix);

/**
 * Lists (segments).
 * `listsPath('/search')` -> `/crm/v3/lists/search`
 */
export const listsPath = (suffix: string = ''): string =>
  crmPath(ENDPOINT_VERSIONS.crmLists, 'lists', '', suffix);

/**
 * Marketing emails.
 * `marketingEmailsPath('/')` -> `/marketing/v3/emails/`
 */
export const marketingEmailsPath = (suffix: string = ''): string =>
  `/marketing/${ENDPOINT_VERSIONS.marketingEmails}/emails${suffix}`;
