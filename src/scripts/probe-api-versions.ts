/**
 * Date-Based API Version Probe
 * Location: src/scripts/probe-api-versions.ts
 *
 * Run with: npm run probe:api-versions
 * Requires: HUBSPOT_ACCESS_TOKEN in the environment.
 *
 * ## Why this exists
 *
 * HubSpot's March 2026 release replaced numeric API versions with a date-based
 * scheme (`/{api-name}/YYYY-MM/{resource}`). Only some endpoint families have a
 * confirmed date-based path — the rest are pinned to their numeric version in
 * src/core/api-version.ts precisely because guessing wrong means 404s in
 * production.
 *
 * This script answers the question empirically: for each family this server
 * calls, it issues a cheap read against both the pinned path and the candidate
 * date-based path and reports which resolve. Anything that comes back 2xx on the
 * date-based path is safe to flip in api-version.ts; anything that 404s stays.
 *
 * It only issues GETs, so it is safe to run against a production portal.
 */

import { ENDPOINT_VERSIONS, HUBSPOT_DATE_VERSION } from '../core/api-version.js';

const BASE_URL = process.env.HUBSPOT_API_BASE_URL || 'https://api.hubapi.com';
const TOKEN = process.env.HUBSPOT_ACCESS_TOKEN;

interface Probe {
  family: string;
  pinned: string;
  candidate: string;
}

/**
 * One probe per endpoint family this server touches. `pinned` mirrors what
 * api-version.ts currently produces; `candidate` is the date-based form
 * documented (or inferred) for the same resource.
 */
const PROBES: Probe[] = [
  {
    family: 'objectSchemas',
    pinned: `/crm-object-schemas/${ENDPOINT_VERSIONS.objectSchemas}/schemas`,
    candidate: `/crm-object-schemas/${HUBSPOT_DATE_VERSION}/schemas`
  },
  {
    family: 'crmObjects',
    pinned: `/crm/${ENDPOINT_VERSIONS.crmObjects}/objects/contacts?limit=1`,
    candidate: `/crm/objects/${HUBSPOT_DATE_VERSION}/contacts?limit=1`
  },
  {
    family: 'crmProperties',
    pinned: `/crm/${ENDPOINT_VERSIONS.crmProperties}/properties/contacts`,
    candidate: `/crm/properties/${HUBSPOT_DATE_VERSION}/contacts`
  },
  {
    family: 'crmAssociations',
    pinned: `/crm/${ENDPOINT_VERSIONS.crmAssociations}/associations/contacts/companies/labels`,
    candidate: `/crm/associations/${HUBSPOT_DATE_VERSION}/contacts/companies/labels`
  },
  {
    family: 'crmLists',
    pinned: `/crm/${ENDPOINT_VERSIONS.crmLists}/lists/search?count=1`,
    candidate: `/crm/lists/${HUBSPOT_DATE_VERSION}/search?count=1`
  },
  {
    family: 'marketingEmails',
    pinned: `/marketing/${ENDPOINT_VERSIONS.marketingEmails}/emails/?limit=1`,
    candidate: `/marketing/emails/${HUBSPOT_DATE_VERSION}/?limit=1`
  }
];

async function probe(path: string): Promise<{ status: number; note: string }> {
  try {
    const res = await fetch(`${BASE_URL}${path}`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${TOKEN}`,
        'Content-Type': 'application/json'
      }
    });
    let note = '';
    if (res.status === 403) note = 'reachable but token lacks scope';
    else if (res.status === 404) note = 'path does not exist';
    else if (res.ok) note = 'OK';
    else note = res.statusText;
    return { status: res.status, note };
  } catch (error) {
    return { status: 0, note: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * A 404 is the only status that definitively means "this path is not served".
 * 401/403 mean the path routed fine but the token is not permitted — which
 * still tells us the path exists.
 */
const pathExists = (status: number): boolean => status !== 404 && status !== 0;

async function main(): Promise<void> {
  if (!TOKEN) {
    console.error('HUBSPOT_ACCESS_TOKEN is required. Set it and re-run.');
    process.exit(1);
  }

  console.log(`Probing ${BASE_URL} — date version under test: ${HUBSPOT_DATE_VERSION}\n`);

  const flippable: string[] = [];

  for (const { family, pinned, candidate } of PROBES) {
    const pinnedResult = await probe(pinned);
    const candidateResult = await probe(candidate);

    console.log(`${family}`);
    console.log(`  pinned    ${pinned}`);
    console.log(`            -> ${pinnedResult.status} ${pinnedResult.note}`);
    console.log(`  candidate ${candidate}`);
    console.log(`            -> ${candidateResult.status} ${candidateResult.note}`);

    if (pathExists(candidateResult.status)) {
      flippable.push(family);
      console.log('  VERDICT: date-based path resolves — safe to migrate.\n');
    } else {
      console.log('  VERDICT: date-based path not served — keep the pinned version.\n');
    }
  }

  if (flippable.length > 0) {
    console.log(`Families that can move to ${HUBSPOT_DATE_VERSION}: ${flippable.join(', ')}`);
    console.log('Update ENDPOINT_VERSIONS and the matching builder in src/core/api-version.ts.');
  } else {
    console.log('No families are ready to migrate. Leave src/core/api-version.ts as-is.');
  }
}

main().catch(error => {
  console.error('Probe failed:', error);
  process.exit(1);
});
