/**
 * Custom Objects Tool Tests
 *
 * Covers the BCP's tool surface: registration wiring, schema shape, and the
 * deleteSchema guardrail — the one operation here that can destroy portal-wide
 * configuration.
 */

import { jest } from '@jest/globals';
import { bcp } from '../index.js';
import { tool as deleteSchemaTool } from '../schemas.delete.js';
import { DOMAIN_CONFIGS } from '../../../core/schema-registry.js';

describe('CustomObjects BCP registration', () => {
  it('declares the CustomObjects domain', () => {
    expect(bcp.domain).toBe('CustomObjects');
    expect(bcp.tools.length).toBeGreaterThan(0);
  });

  it('appears in DOMAIN_CONFIGS, which drives the hubspot_getTools domain enum', () => {
    expect(DOMAIN_CONFIGS.CustomObjects).toBeDefined();
  });

  it('exposes a tool for every operation DOMAIN_CONFIGS advertises', () => {
    const toolNames = new Set(bcp.tools.map(t => t.name));
    const missing = DOMAIN_CONFIGS.CustomObjects.operations.filter(op => !toolNames.has(op));

    expect(missing).toEqual([]);
  });

  it('advertises every tool it defines, so none are unreachable', () => {
    const declared = new Set(DOMAIN_CONFIGS.CustomObjects.operations);
    const undeclared = bcp.tools.map(t => t.name).filter(name => !declared.has(name));

    expect(undeclared).toEqual([]);
  });

  it('gives every tool a handler, description and object input schema', () => {
    for (const tool of bcp.tools) {
      expect(typeof tool.handler).toBe('function');
      expect(tool.description.length).toBeGreaterThan(0);
      expect(tool.inputSchema.type).toBe('object');
      expect(Array.isArray(tool.inputSchema.required)).toBe(true);
    }
  });

  it('requires objectType on every operation that acts on a specific type', () => {
    const typeScoped = bcp.tools.filter(t => t.name !== 'listSchemas' && t.name !== 'createSchema');

    for (const tool of typeScoped) {
      expect(tool.inputSchema.required).toContain('objectType');
    }
  });
});

describe('deleteSchema guardrail', () => {
  const originalToken = process.env.HUBSPOT_ACCESS_TOKEN;

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.HUBSPOT_ACCESS_TOKEN = 'pat-na1-test-token-value-000000000000';
  });

  afterAll(() => {
    if (originalToken === undefined) {
      delete process.env.HUBSPOT_ACCESS_TOKEN;
    } else {
      process.env.HUBSPOT_ACCESS_TOKEN = originalToken;
    }
  });

  it('requires confirm, confirmName and objectType', () => {
    expect(deleteSchemaTool.inputSchema.required).toEqual(
      expect.arrayContaining(['objectType', 'confirmName', 'confirm'])
    );
  });

  it('refuses when confirm is false, without contacting the API', async () => {
    await expect(
      deleteSchemaTool.handler({ objectType: '2-12345', confirmName: 'car', confirm: false })
    ).rejects.toThrow(/confirm must be explicitly true/);
  });

  it('refuses when confirm is omitted', async () => {
    await expect(
      deleteSchemaTool.handler({ objectType: '2-12345', confirmName: 'car' })
    ).rejects.toThrow(/confirm must be explicitly true/);
  });

  it('refuses a truthy-but-not-true confirm value', async () => {
    // Guards against a caller passing the string "true", which would otherwise
    // sail through a loose truthiness check.
    await expect(
      deleteSchemaTool.handler({ objectType: '2-12345', confirmName: 'car', confirm: 'true' })
    ).rejects.toThrow(/confirm must be explicitly true/);
  });

  it('documents itself as destructive', () => {
    expect(deleteSchemaTool.description).toMatch(/DESTRUCTIVE/);
  });
});
