/**
 * Custom Objects Service Unit Tests
 *
 * Covers schema operations (raw apiRequest transport) and record operations
 * (SDK transport) with a mocked HubSpot client.
 */

import { jest } from '@jest/globals';
import { CustomObjectsService } from '../customObjects.service.js';
import { BATCH_LIMIT } from '../customObjects.types.js';
import { ServiceConfig, BcpError } from '../../../core/types.js';
import { HUBSPOT_DATE_VERSION } from '../../../core/api-version.js';

const SCHEMAS_BASE = `/crm-object-schemas/${HUBSPOT_DATE_VERSION}/schemas`;

const mockConfig: ServiceConfig = { hubspotAccessToken: 'mock-token' };

/**
 * Builds a fetch-Response-alike, matching what client.apiRequest resolves to.
 * `ok`/`status` are part of the shape on purpose — apiRequest *resolves* on
 * 4xx/5xx rather than rejecting, so they are the only signal that a call failed.
 */
const jsonResponse = (body: any, status: number = 200) => ({
  ok: status < 400,
  status,
  statusText: '',
  json: async () => body,
  text: async () => JSON.stringify(body)
});

/** A 204 with no body, as returned by a successful DELETE. */
const emptyResponse = () => ({
  ok: true,
  status: 204,
  statusText: 'No Content',
  json: async () => {
    throw new SyntaxError('Unexpected end of JSON input');
  },
  text: async () => ''
});

const mockSchema = (overrides: Record<string, any> = {}) => ({
  id: '2-12345',
  objectTypeId: '2-12345',
  fullyQualifiedName: 'p1234567_car',
  name: 'car',
  labels: { singular: 'Car', plural: 'Cars' },
  primaryDisplayProperty: 'model',
  properties: [{ name: 'model' }, { name: 'make' }],
  ...overrides
});

describe('CustomObjectsService', () => {
  let service: CustomObjectsService;
  let mockClient: any;

  beforeEach(() => {
    jest.clearAllMocks();
    mockClient = {
      apiRequest: jest.fn(),
      crm: {
        objects: {
          basicApi: {
            create: jest.fn(),
            getById: jest.fn(),
            update: jest.fn(),
            archive: jest.fn(),
            getPage: jest.fn()
          },
          searchApi: { doSearch: jest.fn() },
          batchApi: { create: jest.fn(), read: jest.fn() }
        }
      }
    };

    service = new CustomObjectsService(mockConfig);
    // @ts-ignore - inject the mock client
    service.client = mockClient;
    // @ts-ignore - bypass credential verification
    service.initialized = true;
  });

  //=========================================================================
  // Schema operations
  //=========================================================================

  describe('listSchemas()', () => {
    it('requests only custom objects by default', async () => {
      mockClient.apiRequest.mockResolvedValueOnce(jsonResponse({ results: [mockSchema()] }));

      const result = await service.listSchemas();

      expect(mockClient.apiRequest).toHaveBeenCalledWith({
        method: 'GET',
        path: `${SCHEMAS_BASE}?includeStandard=false`
      });
      expect(result).toHaveLength(1);
      expect(result[0].objectTypeId).toBe('2-12345');
    });

    it('includes standard objects when asked', async () => {
      mockClient.apiRequest.mockResolvedValueOnce(jsonResponse({ results: [] }));

      await service.listSchemas(true);

      expect(mockClient.apiRequest).toHaveBeenCalledWith({
        method: 'GET',
        path: `${SCHEMAS_BASE}?includeStandard=true`
      });
    });

    it('returns an empty array when the portal has no custom objects', async () => {
      mockClient.apiRequest.mockResolvedValueOnce(jsonResponse({}));
      await expect(service.listSchemas()).resolves.toEqual([]);
    });

    it('parses the response body rather than reading fields off the Response', async () => {
      // Guards the exact defect this codebase already had elsewhere: treating the
      // fetch Response as if it were the decoded payload.
      const body = { results: [mockSchema()] };
      const response = jsonResponse(body);
      mockClient.apiRequest.mockResolvedValueOnce(response);

      const result = await service.listSchemas();

      expect(result).toEqual(body.results);
    });
  });

  describe('getSchema()', () => {
    it('fetches by objectTypeId', async () => {
      mockClient.apiRequest.mockResolvedValueOnce(jsonResponse(mockSchema()));

      const result = await service.getSchema('2-12345');

      expect(mockClient.apiRequest).toHaveBeenCalledWith({
        method: 'GET',
        path: `${SCHEMAS_BASE}/2-12345`
      });
      expect(result.name).toBe('car');
    });

    it('fetches by fullyQualifiedName', async () => {
      mockClient.apiRequest.mockResolvedValueOnce(jsonResponse(mockSchema()));

      await service.getSchema('p1234567_car');

      expect(mockClient.apiRequest).toHaveBeenCalledWith({
        method: 'GET',
        path: `${SCHEMAS_BASE}/p1234567_car`
      });
    });

    it('rejects an empty objectType without calling the API', async () => {
      await expect(service.getSchema('')).rejects.toThrow(BcpError);
      expect(mockClient.apiRequest).not.toHaveBeenCalled();
    });

    it('surfaces a 404 as a NOT_FOUND BcpError', async () => {
      mockClient.apiRequest.mockRejectedValueOnce(Object.assign(new Error('not found'), { status: 404 }));

      await expect(service.getSchema('2-99999')).rejects.toMatchObject({ code: 'NOT_FOUND' });
    });
  });

  describe('createSchema()', () => {
    const validInput = {
      name: 'car',
      labels: { singular: 'Car', plural: 'Cars' },
      primaryDisplayProperty: 'model',
      properties: [
        { name: 'model', label: 'Model' },
        { name: 'make', label: 'Make' }
      ]
    };

    it('POSTs the schema body', async () => {
      mockClient.apiRequest.mockResolvedValueOnce(jsonResponse(mockSchema()));

      const result = await service.createSchema(validInput);

      expect(mockClient.apiRequest).toHaveBeenCalledWith({
        method: 'POST',
        path: SCHEMAS_BASE,
        body: validInput
      });
      expect(result.objectTypeId).toBe('2-12345');
    });

    it('rejects a name that is not a valid identifier', async () => {
      await expect(
        service.createSchema({ ...validInput, name: '2cars!' })
      ).rejects.toThrow(/only letters, numbers and underscores/);
      expect(mockClient.apiRequest).not.toHaveBeenCalled();
    });

    it('rejects an empty properties array', async () => {
      await expect(
        service.createSchema({ ...validInput, properties: [] })
      ).rejects.toThrow(/At least one property definition/);
    });

    it('rejects a primaryDisplayProperty that is not among the defined properties', async () => {
      await expect(
        service.createSchema({ ...validInput, primaryDisplayProperty: 'nonexistent' })
      ).rejects.toThrow(/primaryDisplayProperty references properties that are not defined/);
      expect(mockClient.apiRequest).not.toHaveBeenCalled();
    });

    it('rejects requiredProperties referencing undefined properties', async () => {
      await expect(
        service.createSchema({ ...validInput, requiredProperties: ['model', 'vin'] })
      ).rejects.toThrow(/requiredProperties references properties that are not defined in this schema: vin/);
    });

    it('rejects labels missing a plural form', async () => {
      await expect(
        service.createSchema({ ...validInput, labels: { singular: 'Car', plural: '' } })
      ).rejects.toThrow(/labels.singular and labels.plural/);
    });
  });

  describe('updateSchema()', () => {
    it('PATCHes the supplied changes', async () => {
      mockClient.apiRequest.mockResolvedValueOnce(jsonResponse(mockSchema()));

      await service.updateSchema('2-12345', { description: 'Fleet vehicles' });

      expect(mockClient.apiRequest).toHaveBeenCalledWith({
        method: 'PATCH',
        path: `${SCHEMAS_BASE}/2-12345`,
        body: { description: 'Fleet vehicles' }
      });
    });

    it('refuses an attempt to rename the object type', async () => {
      await expect(
        service.updateSchema('2-12345', { name: 'truck' } as any)
      ).rejects.toThrow(/name is immutable/);
      expect(mockClient.apiRequest).not.toHaveBeenCalled();
    });

    it('refuses an empty change set', async () => {
      await expect(service.updateSchema('2-12345', {})).rejects.toThrow(/No schema changes/);
    });
  });

  describe('deleteSchema()', () => {
    it('archives with a single unflagged call by default', async () => {
      mockClient.apiRequest.mockResolvedValueOnce(emptyResponse());

      await service.deleteSchema('2-12345');

      expect(mockClient.apiRequest).toHaveBeenCalledTimes(1);
      expect(mockClient.apiRequest).toHaveBeenCalledWith({
        method: 'DELETE',
        path: `${SCHEMAS_BASE}/2-12345`
      });
    });

    it('archives first, then purges, for a hard delete', async () => {
      // `?archived=true` selects an already-archived type to purge — it is not a
      // "delete harder" flag. Verified live on 2026-08-05: sending it alone
      // against a live type fails with "Couldn't find soft-deleted object
      // type(s)", so a permanent delete is necessarily two calls.
      mockClient.apiRequest.mockResolvedValue(emptyResponse());

      await service.deleteSchema('2-12345', true);

      expect(mockClient.apiRequest).toHaveBeenCalledTimes(2);
      expect(mockClient.apiRequest).toHaveBeenNthCalledWith(1, {
        method: 'DELETE',
        path: `${SCHEMAS_BASE}/2-12345`
      });
      expect(mockClient.apiRequest).toHaveBeenNthCalledWith(2, {
        method: 'DELETE',
        path: `${SCHEMAS_BASE}/2-12345?archived=true`
      });
    });

    it('does not attempt the purge when archiving is refused', async () => {
      // HubSpot refuses the archive while records still reference the type.
      mockClient.apiRequest.mockResolvedValueOnce(
        jsonResponse({ status: 'error', message: 'Object type 2-12345 cannot be deleted until all object records are deleted' }, 409)
      );

      await expect(service.deleteSchema('2-12345', true)).rejects.toThrow(/until all object records are deleted/);
      expect(mockClient.apiRequest).toHaveBeenCalledTimes(1);
    });

    it('reports a half-finished hard delete distinguishably', async () => {
      // Archive succeeded, purge failed — the type is gone but its name is still
      // reserved, which is a materially different state to report.
      mockClient.apiRequest
        .mockResolvedValueOnce(emptyResponse())
        .mockResolvedValueOnce(jsonResponse({ status: 'error', message: 'purge failed' }, 500));

      await expect(service.deleteSchema('2-12345', true)).rejects.toThrow(
        /Archived object schema .* but failed to purge/
      );
    });
  });

  //=========================================================================
  // Unsuccessful raw API responses
  //
  // `client.apiRequest` resolves on 4xx/5xx instead of rejecting — verified
  // against a live portal on 2026-08-05. Every schema call therefore has to
  // inspect the status itself, or an error body is returned as if it were data.
  //=========================================================================

  describe('failed apiRequest responses', () => {
    const missingScopeBody = {
      status: 'error',
      message: "This app hasn't been granted all required scopes to make this call.",
      errors: [
        {
          message: 'All of the following scopes are required.',
          context: { requiredGranularScopes: ['crm.schemas.custom.write'] }
        }
      ],
      category: 'MISSING_SCOPES'
    };

    it('throws on a 403 instead of returning the error body as a schema', async () => {
      mockClient.apiRequest.mockResolvedValueOnce(jsonResponse(missingScopeBody, 403));

      await expect(
        service.createSchema({
          name: 'car',
          labels: { singular: 'Car', plural: 'Cars' },
          primaryDisplayProperty: 'model',
          properties: [{ name: 'model', label: 'Model' }]
        })
      ).rejects.toMatchObject({ code: 'AUTH_ERROR', status: 403 });
    });

    it('names the scope the token is missing', async () => {
      mockClient.apiRequest.mockResolvedValueOnce(jsonResponse(missingScopeBody, 403));

      await expect(service.listSchemas()).rejects.toThrow(
        /Required scope\(s\): crm\.schemas\.custom\.write/
      );
    });

    it('maps a 404 body to NOT_FOUND', async () => {
      mockClient.apiRequest.mockResolvedValueOnce(
        jsonResponse({ status: 'error', message: 'resource not found' }, 404)
      );

      await expect(service.getSchema('2-99999')).rejects.toMatchObject({
        code: 'NOT_FOUND',
        status: 404
      });
    });

    it('reports a refused delete rather than claiming success', async () => {
      // HubSpot rejects a schema delete while records still reference the type.
      mockClient.apiRequest.mockResolvedValueOnce(
        jsonResponse(
          { status: 'error', message: 'Object type 2-12345 cannot be deleted until all object records are deleted' },
          409
        )
      );

      await expect(service.deleteSchema('2-12345', true)).rejects.toThrow(
        /until all object records are deleted/
      );
    });

    it('preserves the API status through the update path', async () => {
      mockClient.apiRequest.mockResolvedValueOnce(
        jsonResponse({ status: 'error', message: 'invalid input' }, 400)
      );

      await expect(
        service.updateSchema('2-12345', { description: 'x' })
      ).rejects.toMatchObject({ code: 'VALIDATION_ERROR', status: 400 });
    });
  });

  //=========================================================================
  // Record operations
  //=========================================================================

  describe('createRecord()', () => {
    it('stringifies property values before sending', async () => {
      mockClient.crm.objects.basicApi.create.mockResolvedValueOnce({ id: '1', properties: {} });

      await service.createRecord('2-12345', { year: 2024, model: 'Civic', inStock: true });

      expect(mockClient.crm.objects.basicApi.create).toHaveBeenCalledWith('2-12345', {
        properties: { year: '2024', model: 'Civic', inStock: 'true' },
        associations: []
      });
    });

    it('drops null and undefined property values', async () => {
      mockClient.crm.objects.basicApi.create.mockResolvedValueOnce({ id: '1', properties: {} });

      await service.createRecord('2-12345', { model: 'Civic', color: null, trim: undefined });

      expect(mockClient.crm.objects.basicApi.create).toHaveBeenCalledWith('2-12345', {
        properties: { model: 'Civic' },
        associations: []
      });
    });

    it('maps associations and defaults the category to HUBSPOT_DEFINED', async () => {
      mockClient.crm.objects.basicApi.create.mockResolvedValueOnce({ id: '1', properties: {} });

      await service.createRecord('2-12345', { model: 'Civic' }, [
        { toObjectType: 'contacts', toObjectId: '501', associationTypeId: 3 }
      ]);

      const [, payload] = mockClient.crm.objects.basicApi.create.mock.calls[0] as any[];
      expect(payload.associations).toEqual([
        { to: { id: '501' }, types: [{ associationCategory: 'HUBSPOT_DEFINED', associationTypeId: 3 }] }
      ]);
    });

    it('rejects an empty properties object', async () => {
      await expect(service.createRecord('2-12345', {})).rejects.toThrow(/At least one property/);
      expect(mockClient.crm.objects.basicApi.create).not.toHaveBeenCalled();
    });

    it('rejects a missing objectType', async () => {
      await expect(service.createRecord('', { model: 'Civic' })).rejects.toThrow(/objectType is required/);
    });
  });

  describe('getRecord()', () => {
    it('passes properties, associations and idProperty through in SDK argument order', async () => {
      mockClient.crm.objects.basicApi.getById.mockResolvedValueOnce({ id: '1', properties: {} });

      await service.getRecord('2-12345', 'VIN123', ['model'], ['contacts'], 'vin');

      expect(mockClient.crm.objects.basicApi.getById).toHaveBeenCalledWith(
        '2-12345', 'VIN123', ['model'], undefined, ['contacts'], false, 'vin'
      );
    });

    it('normalizes Date instances to ISO strings', async () => {
      mockClient.crm.objects.basicApi.getById.mockResolvedValueOnce({
        id: '1',
        properties: { model: 'Civic' },
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
        updatedAt: new Date('2026-02-01T00:00:00.000Z')
      });

      const record = await service.getRecord('2-12345', '1');

      expect(record.createdAt).toBe('2026-01-01T00:00:00.000Z');
      expect(record.updatedAt).toBe('2026-02-01T00:00:00.000Z');
    });

    it('surfaces a 404 as NOT_FOUND', async () => {
      mockClient.crm.objects.basicApi.getById.mockRejectedValueOnce(
        Object.assign(new Error('not found'), { status: 404 })
      );

      await expect(service.getRecord('2-12345', '999')).rejects.toMatchObject({ code: 'NOT_FOUND' });
    });

    it('requires a recordId', async () => {
      await expect(service.getRecord('2-12345', '')).rejects.toThrow(/recordId is required/);
    });
  });

  describe('updateRecord()', () => {
    it('sends only the supplied properties', async () => {
      mockClient.crm.objects.basicApi.update.mockResolvedValueOnce({ id: '1', properties: {} });

      await service.updateRecord('2-12345', '1', { mileage: 42000 }, 'vin');

      expect(mockClient.crm.objects.basicApi.update).toHaveBeenCalledWith(
        '2-12345', '1', { properties: { mileage: '42000' } }, 'vin'
      );
    });

    it('rejects an empty change set', async () => {
      await expect(service.updateRecord('2-12345', '1', {})).rejects.toThrow(/At least one property/);
    });
  });

  describe('deleteRecord()', () => {
    it('archives the record', async () => {
      mockClient.crm.objects.basicApi.archive.mockResolvedValueOnce(undefined);

      await service.deleteRecord('2-12345', '1');

      expect(mockClient.crm.objects.basicApi.archive).toHaveBeenCalledWith('2-12345', '1');
    });
  });

  describe('listRecords()', () => {
    it('surfaces the forward cursor when more pages exist', async () => {
      mockClient.crm.objects.basicApi.getPage.mockResolvedValueOnce({
        results: [{ id: '1', properties: {} }],
        paging: { next: { after: 'cursor-2' } }
      });

      const page = await service.listRecords('2-12345', 25, 'cursor-1', ['model']);

      expect(mockClient.crm.objects.basicApi.getPage).toHaveBeenCalledWith(
        '2-12345', 25, 'cursor-1', ['model'], undefined, undefined, false
      );
      expect(page.pagination).toEqual({ after: 'cursor-2' });
      expect(page.results).toHaveLength(1);
    });

    it('omits pagination on the last page', async () => {
      mockClient.crm.objects.basicApi.getPage.mockResolvedValueOnce({ results: [], paging: undefined });

      const page = await service.listRecords('2-12345');

      expect(page.pagination).toBeUndefined();
    });
  });

  describe('searchRecords()', () => {
    it('coerces filter values to strings and defaults the cursor', async () => {
      mockClient.crm.objects.searchApi.doSearch.mockResolvedValueOnce({ results: [], total: 0 });

      await service.searchRecords(
        '2-12345',
        [{ filters: [{ propertyName: 'year', operator: 'GTE', value: 2020 }] }],
        ['model'],
        5
      );

      const [objectType, request] = mockClient.crm.objects.searchApi.doSearch.mock.calls[0] as any[];
      expect(objectType).toBe('2-12345');
      expect(request.filterGroups[0].filters[0]).toEqual({
        propertyName: 'year',
        operator: 'GTE',
        value: '2020'
      });
      expect(request.after).toBe('0');
      expect(request.limit).toBe(5);
    });

    it('maps IN-style values arrays to strings', async () => {
      mockClient.crm.objects.searchApi.doSearch.mockResolvedValueOnce({ results: [] });

      await service.searchRecords('2-12345', [
        { filters: [{ propertyName: 'year', operator: 'IN', values: [2020, 2021] }] }
      ]);

      const [, request] = mockClient.crm.objects.searchApi.doSearch.mock.calls[0] as any[];
      expect(request.filterGroups[0].filters[0].values).toEqual(['2020', '2021']);
    });

    it('passes a free-text query through', async () => {
      mockClient.crm.objects.searchApi.doSearch.mockResolvedValueOnce({ results: [] });

      await service.searchRecords('2-12345', [], undefined, 10, undefined, undefined, 'Civic');

      const [, request] = mockClient.crm.objects.searchApi.doSearch.mock.calls[0] as any[];
      expect(request.query).toBe('Civic');
    });
  });

  describe('batch operations', () => {
    it(`rejects more than ${BATCH_LIMIT} create inputs before calling the API`, async () => {
      const inputs = Array.from({ length: BATCH_LIMIT + 1 }, () => ({ properties: { model: 'Civic' } }));

      await expect(service.batchCreateRecords('2-12345', inputs)).rejects.toThrow(
        new RegExp(`at most ${BATCH_LIMIT} inputs`)
      );
      expect(mockClient.crm.objects.batchApi.create).not.toHaveBeenCalled();
    });

    it(`accepts exactly ${BATCH_LIMIT} create inputs`, async () => {
      mockClient.crm.objects.batchApi.create.mockResolvedValueOnce({ status: 'COMPLETE', results: [] });
      const inputs = Array.from({ length: BATCH_LIMIT }, () => ({ properties: { model: 'Civic' } }));

      await expect(service.batchCreateRecords('2-12345', inputs)).resolves.toBeDefined();
      expect(mockClient.crm.objects.batchApi.create).toHaveBeenCalled();
    });

    it('rejects an empty inputs array', async () => {
      await expect(service.batchCreateRecords('2-12345', [])).rejects.toThrow(/non-empty inputs array/);
    });

    it(`rejects more than ${BATCH_LIMIT} read IDs`, async () => {
      const ids = Array.from({ length: BATCH_LIMIT + 1 }, (_, i) => String(i));

      await expect(service.batchReadRecords('2-12345', ids)).rejects.toThrow(
        new RegExp(`at most ${BATCH_LIMIT} inputs`)
      );
      expect(mockClient.crm.objects.batchApi.read).not.toHaveBeenCalled();
    });

    it('reads by a unique property when idProperty is supplied', async () => {
      mockClient.crm.objects.batchApi.read.mockResolvedValueOnce({ status: 'COMPLETE', results: [] });

      await service.batchReadRecords('2-12345', ['VIN1', 'VIN2'], ['model'], 'vin');

      expect(mockClient.crm.objects.batchApi.read).toHaveBeenCalledWith('2-12345', {
        inputs: [{ id: 'VIN1' }, { id: 'VIN2' }],
        properties: ['model'],
        propertiesWithHistory: [],
        idProperty: 'vin'
      });
    });

    it('reports partial failures', async () => {
      mockClient.crm.objects.batchApi.create.mockResolvedValueOnce({
        status: 'COMPLETE',
        results: [{ id: '1', properties: {} }],
        numErrors: 1,
        errors: [{ message: 'bad property' }]
      });

      const result = await service.batchCreateRecords('2-12345', [{ properties: { model: 'Civic' } }]);

      expect(result.numErrors).toBe(1);
      expect(result.errors).toHaveLength(1);
      expect(result.results).toHaveLength(1);
    });
  });

  describe('initialization guard', () => {
    it('refuses operations before the service is initialized', async () => {
      const uninitialized = new CustomObjectsService(mockConfig);
      // @ts-ignore - inject the mock client without marking initialized
      uninitialized.client = mockClient;

      await expect(uninitialized.listSchemas()).rejects.toThrow(BcpError);
      expect(mockClient.apiRequest).not.toHaveBeenCalled();
    });
  });
});
