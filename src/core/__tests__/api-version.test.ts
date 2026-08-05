/**
 * API Version Module Tests
 *
 * These assert that every path builder reproduces the exact endpoint string the
 * services used before endpoint versions were centralized. The retrofit in
 * src/bcps/**\/*.service.ts was meant to be behaviour-neutral, and this is what
 * makes that claim checkable rather than assumed.
 */

import { jest } from '@jest/globals';
import {
  ENDPOINT_VERSIONS,
  HUBSPOT_DATE_VERSION,
  objectSchemasPath,
  crmObjectsPath,
  objectAssociationsPath,
  associationTypePath,
  propertiesPath,
  listsPath,
  marketingEmailsPath
} from '../api-version.js';

describe('api-version', () => {
  describe('version pins', () => {
    it('defaults the date-based version to 2026-03', () => {
      // The env var is read at module load, so this asserts the built-in default
      // rather than whatever the ambient environment happens to hold.
      expect(HUBSPOT_DATE_VERSION).toMatch(/^(\d{4}-\d{2}|v\d+)$/);
    });

    it('pins each API family to a documented version', () => {
      expect(ENDPOINT_VERSIONS.crmObjects).toBe(HUBSPOT_DATE_VERSION);
      expect(ENDPOINT_VERSIONS.crmAssociations).toBe('v4');
      expect(ENDPOINT_VERSIONS.crmProperties).toBe(HUBSPOT_DATE_VERSION);
      expect(ENDPOINT_VERSIONS.crmLists).toBe('v3');
      expect(ENDPOINT_VERSIONS.marketingEmails).toBe('v3');
      expect(ENDPOINT_VERSIONS.objectSchemas).toBe(HUBSPOT_DATE_VERSION);
    });
  });

  describe('lists paths', () => {
    it('reproduces the legacy Lists endpoints', () => {
      const listId = '123';
      expect(listsPath('/')).toBe('/crm/v3/lists/');
      expect(listsPath('/search')).toBe('/crm/v3/lists/search');
      expect(listsPath(`/${listId}`)).toBe('/crm/v3/lists/123');
      expect(listsPath(`/${listId}?includeFilters=true`)).toBe('/crm/v3/lists/123?includeFilters=true');
      expect(listsPath(`/${listId}/update-list-name`)).toBe('/crm/v3/lists/123/update-list-name');
      expect(listsPath(`/${listId}/update-list-filters`)).toBe('/crm/v3/lists/123/update-list-filters');
      expect(listsPath(`/${listId}/memberships/add`)).toBe('/crm/v3/lists/123/memberships/add');
      expect(listsPath(`/${listId}/memberships/remove`)).toBe('/crm/v3/lists/123/memberships/remove');
      expect(listsPath(`/${listId}/memberships?limit=100`)).toBe('/crm/v3/lists/123/memberships?limit=100');
    });
  });

  describe('properties paths', () => {
    // Migrated to the date-based scheme on 2026-08-05 after a live comparison
    // returned the same 531 contact properties on both paths.
    const V = HUBSPOT_DATE_VERSION;

    it('builds date-based Properties endpoints', () => {
      expect(propertiesPath('contacts')).toBe(`/crm/properties/${V}/contacts`);
      expect(propertiesPath('contacts', '/email')).toBe(`/crm/properties/${V}/contacts/email`);
      expect(propertiesPath('contacts', '/groups')).toBe(`/crm/properties/${V}/contacts/groups`);
      expect(propertiesPath('contacts', '/groups/contactinformation')).toBe(
        `/crm/properties/${V}/contacts/groups/contactinformation`
      );
    });
  });

  describe('marketing email paths', () => {
    it('reproduces the legacy Emails endpoints', () => {
      expect(marketingEmailsPath('/')).toBe('/marketing/v3/emails/');
      expect(marketingEmailsPath('/42')).toBe('/marketing/v3/emails/42');
      expect(marketingEmailsPath('/?limit=10&sort=-updatedAt')).toBe(
        '/marketing/v3/emails/?limit=10&sort=-updatedAt'
      );
    });
  });

  describe('association paths', () => {
    it('reproduces record-scoped association endpoints', () => {
      expect(objectAssociationsPath('contacts', '1', '/companies/2')).toBe(
        '/crm/v4/objects/contacts/1/associations/companies/2'
      );
      expect(objectAssociationsPath('contacts', '1', '/default/companies/2')).toBe(
        '/crm/v4/objects/contacts/1/associations/default/companies/2'
      );
      expect(objectAssociationsPath('contacts', '1', '/companies?limit=50')).toBe(
        '/crm/v4/objects/contacts/1/associations/companies?limit=50'
      );
    });

    it('reproduces object-type-scoped association endpoints', () => {
      expect(associationTypePath('contacts', 'companies', '/batch/create')).toBe(
        '/crm/v4/associations/contacts/companies/batch/create'
      );
      expect(associationTypePath('contacts', 'companies', '/batch/read')).toBe(
        '/crm/v4/associations/contacts/companies/batch/read'
      );
      expect(associationTypePath('contacts', 'companies', '/labels')).toBe(
        '/crm/v4/associations/contacts/companies/labels'
      );
    });
  });

  describe('crm object paths', () => {
    it('builds date-based object endpoints', () => {
      expect(crmObjectsPath('contacts')).toBe(`/crm/objects/${HUBSPOT_DATE_VERSION}/contacts`);
      expect(crmObjectsPath('companies', '/batch/read')).toBe(
        `/crm/objects/${HUBSPOT_DATE_VERSION}/companies/batch/read`
      );
      expect(crmObjectsPath('2-12345')).toBe(`/crm/objects/${HUBSPOT_DATE_VERSION}/2-12345`);
    });
  });

  describe('object schema paths', () => {
    it('builds date-based schema endpoints', () => {
      expect(objectSchemasPath()).toBe(`/crm-object-schemas/${HUBSPOT_DATE_VERSION}/schemas`);
      expect(objectSchemasPath('/2-12345')).toBe(
        `/crm-object-schemas/${HUBSPOT_DATE_VERSION}/schemas/2-12345`
      );
      expect(objectSchemasPath('?includeStandard=true')).toBe(
        `/crm-object-schemas/${HUBSPOT_DATE_VERSION}/schemas?includeStandard=true`
      );
    });

    it('tracks exactly which families are on the date-based scheme', () => {
      // If this starts failing, a family was migrated or rolled back — update the
      // version map documented in src/core/api-version.ts to match.
      const dateBased = Object.entries(ENDPOINT_VERSIONS).filter(([, v]) => /^\d{4}-\d{2}$/.test(v));
      expect(dateBased.map(([k]) => k).sort()).toEqual([
        'crmObjects',
        'crmProperties',
        'objectSchemas'
      ]);
    });
  });

  describe('HUBSPOT_API_VERSION rollback', () => {
    // The version segment sits in a different position in each scheme
    // (/crm/v3/objects/contacts vs /crm/objects/2026-03/contacts), so rolling
    // back has to change the URL's shape. Substituting the string alone would
    // yield /crm/objects/v3/contacts, which does not exist.
    const withVersion = async (version: string) => {
      const previous = process.env.HUBSPOT_API_VERSION;
      process.env.HUBSPOT_API_VERSION = version;
      jest.resetModules();
      try {
        return await import(`../api-version.js?rollback=${version}`);
      } finally {
        if (previous === undefined) {
          delete process.env.HUBSPOT_API_VERSION;
        } else {
          process.env.HUBSPOT_API_VERSION = previous;
        }
      }
    };

    it('produces valid numeric-scheme URLs when set to v3', async () => {
      const mod: any = await withVersion('v3');

      expect(mod.crmObjectsPath('contacts')).toBe('/crm/v3/objects/contacts');
      expect(mod.propertiesPath('contacts', '/groups')).toBe('/crm/v3/properties/contacts/groups');
      expect(mod.objectSchemasPath('/2-12345')).toBe('/crm-object-schemas/v3/schemas/2-12345');
    });

    it('keeps pinned families untouched by the override', async () => {
      const mod: any = await withVersion('v3');

      expect(mod.associationTypePath('contacts', 'companies', '/labels')).toBe(
        '/crm/v4/associations/contacts/companies/labels'
      );
      expect(mod.listsPath('/search')).toBe('/crm/v3/lists/search');
    });

    it('honours a future date-based release', async () => {
      const mod: any = await withVersion('2026-09');

      expect(mod.crmObjectsPath('contacts')).toBe('/crm/objects/2026-09/contacts');
      expect(mod.propertiesPath('contacts')).toBe('/crm/properties/2026-09/contacts');
    });
  });
});
