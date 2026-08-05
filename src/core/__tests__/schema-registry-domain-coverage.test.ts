/**
 * Regression guard: every advertised domain must actually load.
 * Location: src/core/__tests__/schema-registry-domain-coverage.test.ts
 *
 * `DOMAIN_CONFIGS` is what drives the `domain` enum on `hubspot_getTools`, but
 * the BCP itself is loaded by a *separate* switch in `SchemaRegistry.loadBcp`.
 * Nothing ties the two together, so a domain can be advertised to clients and
 * then fail to load — which is exactly what shipped for `CustomObjects`: it was
 * added to `DOMAIN_CONFIGS` only, so `hubspot_getTools` offered the domain and
 * then answered `Unknown BCP domain: CustomObjects`. `hubspot_useTools` still
 * worked, because the delegator keeps its own (correct) copy of the switch, so
 * the gap was invisible to any test that only exercised execution.
 *
 * This walks every key in `DOMAIN_CONFIGS` and resolves the first operation's
 * schema, which forces `loadBcp` down the switch for that domain.
 */

import { describe, it, expect } from '@jest/globals';
import { SchemaRegistry, DOMAIN_CONFIGS } from '../schema-registry.js';

/**
 * Associations cannot be loaded under jest: importing its BCP throws
 * `module is not defined`, the repo's known CommonJS-under-ESM harness defect
 * (same root cause as the ~6 pre-existing failing suites). It is a test-
 * environment artifact, not a product defect — verified 2026-08-05 against the
 * live server, where `hubspot_getTools {domain: 'Associations'}` resolves
 * normally. Drop this exclusion once the ESM defect is fixed.
 */
const HARNESS_BROKEN = new Set(['Associations']);

describe('SchemaRegistry domain coverage', () => {
  const domains = Object.keys(DOMAIN_CONFIGS).filter(d => !HARNESS_BROKEN.has(d));

  it('advertises at least one domain', () => {
    expect(domains.length).toBeGreaterThan(0);
  });

  it.each(domains)('loads the BCP for advertised domain %s', async domain => {
    const registry = new SchemaRegistry();
    const [operation] = DOMAIN_CONFIGS[domain].operations;
    expect(operation).toBeDefined();

    // includeContext: false — context enrichment needs a live ContextRegistry
    // and is irrelevant to whether the BCP resolves.
    const detail = await registry.getOperationSchema(domain, operation, false);

    expect(detail.domain).toBe(domain);
    expect(detail.schema).toBeDefined();
  });

  it('resolves every operation of every domain', async () => {
    const registry = new SchemaRegistry();
    const failures: string[] = [];

    for (const domain of domains) {
      for (const operation of DOMAIN_CONFIGS[domain].operations) {
        try {
          await registry.getOperationSchema(domain, operation, false);
        } catch (error) {
          failures.push(`${domain}.${operation}: ${(error as Error).message}`);
        }
      }
    }

    expect(failures).toEqual([]);
  });
});
