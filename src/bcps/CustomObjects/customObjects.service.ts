/**
 * Custom Objects Service
 * Location: src/bcps/CustomObjects/customObjects.service.ts
 *
 * Handles HubSpot custom object *schemas* (the object type definitions) and
 * custom object *records* (instances of those types).
 *
 * Used by:
 * - src/bcps/CustomObjects/*.ts (tool definitions)
 * - src/core/context/providers/custom-object-schema.provider.ts
 *
 * ## Two APIs, two transports
 *
 * Schema operations go through raw `apiRequest` against the object schemas API,
 * which has no SDK client. Record operations go through `client.crm.objects.*`,
 * whose methods already take an `objectType` argument and accept custom object
 * type IDs (`2-XXXXXXX`) wherever a standard type name would go.
 *
 * Endpoint versions come from src/core/api-version.ts — never hardcode them here.
 */

import { HubspotBaseService } from '../../core/base-service.js';
import { BcpError } from '../../core/types.js';
import { objectSchemasPath } from '../../core/api-version.js';
import {
  BATCH_LIMIT,
  CreateSchemaInput,
  UpdateSchemaInput,
  ObjectSchema,
  CustomObjectRecord,
  CustomObjectRecordPage,
  RecordAssociationInput,
  BatchRecordResult
} from './customObjects.types.js';
import {
  FilterOperatorEnum,
  AssociationSpecAssociationCategoryEnum,
  PublicObjectSearchRequest
} from '@hubspot/api-client/lib/codegen/crm/objects/index.js';

export class CustomObjectsService extends HubspotBaseService {
  //===========================================================================
  // Internal helpers
  //===========================================================================

  /**
   * Parses a raw fetch Response from `apiRequest`.
   *
   * `client.apiRequest()` resolves to a Response whose body has not been read.
   * Accessing fields on it directly yields undefined, so every schema call must
   * go through here.
   *
   * It also *resolves* on 4xx/5xx rather than rejecting — verified against a live
   * portal on 2026-08-05, where a 403 and a malformed-ID 400 both came back as
   * resolved responses. Without the `ok` check below, the error body is returned
   * as if it were a schema and the caller sees a success with every field
   * undefined instead of the reason it failed.
   */
  private async parse<T>(response: any, context: string): Promise<T> {
    if (!response || typeof response.json !== 'function') {
      // Already-parsed payload (e.g. from a test double).
      return response as T;
    }

    await this.assertOk(response, context);

    // A successful DELETE carries no body, so `.json()` would throw on it.
    if (response.status === 204 || typeof response.text !== 'function') {
      return response.status === 204 ? (undefined as T) : ((await response.json()) as T);
    }

    const text = await response.text();
    if (!text) {
      return undefined as T;
    }

    try {
      return JSON.parse(text) as T;
    } catch {
      throw new BcpError(
        `${context}: the API returned a non-JSON body (HTTP ${response.status}): ` +
          `${text.slice(0, 200)}`,
        'API_ERROR',
        response.status ?? 500
      );
    }
  }

  /**
   * Throws a BcpError describing an unsuccessful raw API response.
   *
   * HubSpot's error bodies carry the actionable detail — `category`, and for
   * scope failures a `requiredGranularScopes` list naming exactly which scope is
   * missing. All of it is surfaced, because the alternative is a bare status code
   * that leaves the caller guessing.
   */
  private async assertOk(response: any, context: string): Promise<void> {
    if (response.ok !== false) {
      return;
    }

    const status: number = typeof response.status === 'number' ? response.status : 500;

    let body: any;
    try {
      body = await response.json();
    } catch {
      body = undefined;
    }

    const parts: string[] = [body?.message || response.statusText || `HTTP ${status}`];

    const scopes: string[] = Array.isArray(body?.errors)
      ? [...new Set(body.errors.flatMap((e: any) => e?.context?.requiredGranularScopes || []))] as string[]
      : [];
    if (scopes.length > 0) {
      parts.push(`Required scope(s): ${scopes.join(', ')}.`);
    }

    if (body?.category && body.category !== 'VALIDATION_ERROR') {
      parts.push(`(category: ${body.category})`);
    }

    const codeByStatus: Record<number, string> = {
      400: 'VALIDATION_ERROR',
      401: 'AUTH_ERROR',
      403: 'AUTH_ERROR',
      404: 'NOT_FOUND',
      409: 'CONFLICT_ERROR',
      429: 'RATE_LIMIT_ERROR'
    };

    throw new BcpError(
      `${context}: ${parts.join(' ')}`,
      codeByStatus[status] || 'API_ERROR',
      status
    );
  }

  /**
   * Rethrows a failure without flattening it.
   *
   * `handleApiError` rewrites everything to API_ERROR/500, which would discard
   * the status and message that `assertOk` just recovered from the response body.
   */
  private fail(error: unknown, context: string): never {
    if (error instanceof BcpError) {
      throw error;
    }
    throw this.handleApiError(error, context);
  }

  /**
   * Rejects an object type identifier that is empty or obviously malformed.
   * Accepts custom IDs (`2-12345`), standard IDs (`0-1`), fully qualified names
   * (`p12345_car`), and plain object names (`cars`).
   */
  private requireObjectType(objectType: string, operation: string): void {
    if (!objectType || typeof objectType !== 'string' || !objectType.trim()) {
      throw new BcpError(
        `objectType is required for ${operation}. Use the objectTypeId (e.g. '2-12345'), ` +
          `the fullyQualifiedName (e.g. 'p12345_car'), or list schemas first to discover it.`,
        'VALIDATION_ERROR',
        400
      );
    }
  }

  /** Enforces the API's 100-input ceiling before the request is sent. */
  private requireBatchSize(inputs: unknown[], operation: string): void {
    if (!Array.isArray(inputs) || inputs.length === 0) {
      throw new BcpError(`${operation} requires a non-empty inputs array`, 'VALIDATION_ERROR', 400);
    }
    if (inputs.length > BATCH_LIMIT) {
      throw new BcpError(
        `${operation} accepts at most ${BATCH_LIMIT} inputs per request (received ${inputs.length}). ` +
          `Split the work into chunks of ${BATCH_LIMIT}.`,
        'VALIDATION_ERROR',
        400
      );
    }
  }

  /** Normalizes a record from the SDK into our shape. */
  private toRecord(raw: any): CustomObjectRecord {
    return {
      id: raw.id,
      properties: raw.properties || {},
      createdAt: raw.createdAt instanceof Date ? raw.createdAt.toISOString() : raw.createdAt,
      updatedAt: raw.updatedAt instanceof Date ? raw.updatedAt.toISOString() : raw.updatedAt,
      archived: raw.archived,
      associations: raw.associations
    };
  }

  /** All record property values must be sent as strings. */
  private stringifyProperties(properties: Record<string, any>): Record<string, string> {
    return Object.fromEntries(
      Object.entries(properties)
        .filter(([, value]) => value !== undefined && value !== null)
        .map(([key, value]) => [key, String(value)])
    );
  }

  //===========================================================================
  // Schema operations
  //===========================================================================

  /**
   * Lists object schemas.
   *
   * @param includeStandard - When true, standard objects (contacts, companies,
   *   …) are returned alongside custom ones. Defaults to false, matching the API.
   */
  async listSchemas(includeStandard: boolean = false): Promise<ObjectSchema[]> {
    this.checkInitialized();

    try {
      const response = await this.client.apiRequest({
        method: 'GET',
        path: objectSchemasPath(`?includeStandard=${includeStandard}`)
      });

      const data = await this.parse<{ results?: ObjectSchema[] }>(
        response,
        'Failed to list object schemas'
      );
      return data.results || [];
    } catch (error) {
      this.fail(error, 'Failed to list object schemas');
    }
  }

  /**
   * Retrieves a single schema.
   *
   * @param objectType - objectTypeId (`2-12345`) or fullyQualifiedName (`p12345_car`).
   */
  async getSchema(objectType: string): Promise<ObjectSchema> {
    this.checkInitialized();
    this.requireObjectType(objectType, 'getSchema');

    try {
      const response = await this.client.apiRequest({
        method: 'GET',
        path: objectSchemasPath(`/${objectType}`)
      });

      return await this.parse<ObjectSchema>(
        response,
        `Failed to get object schema '${objectType}'`
      );
    } catch (error) {
      if (this.isNotFound(error)) {
        throw new BcpError(
          `No object schema found for '${objectType}'. Run the listSchemas operation to see available types.`,
          'NOT_FOUND',
          404
        );
      }
      this.fail(error, `Failed to get object schema '${objectType}'`);
    }
  }

  /**
   * Creates a new custom object type.
   *
   * The returned schema carries the `objectTypeId` that every subsequent record
   * operation needs — it is assigned by HubSpot and cannot be chosen.
   */
  async createSchema(input: CreateSchemaInput): Promise<ObjectSchema> {
    this.checkInitialized();
    this.validateRequired(input, ['name', 'labels', 'primaryDisplayProperty', 'properties']);

    if (!/^[a-zA-Z][a-zA-Z0-9_]*$/.test(input.name)) {
      throw new BcpError(
        `Invalid schema name '${input.name}'. Names may contain only letters, numbers and ` +
          `underscores, and must start with a letter. This value is permanent once created.`,
        'VALIDATION_ERROR',
        400
      );
    }

    if (!input.labels.singular || !input.labels.plural) {
      throw new BcpError(
        'labels.singular and labels.plural are both required.',
        'VALIDATION_ERROR',
        400
      );
    }

    if (!Array.isArray(input.properties) || input.properties.length === 0) {
      throw new BcpError(
        'At least one property definition is required to create a schema.',
        'VALIDATION_ERROR',
        400
      );
    }

    // HubSpot rejects display/required/searchable references to properties that
    // do not exist in the same payload, with an error that does not name the
    // offending property. Catching it here produces a far more useful message.
    const defined = new Set(input.properties.map(p => p.name));
    const referenceChecks: Array<[string, string[]]> = [
      ['primaryDisplayProperty', [input.primaryDisplayProperty]],
      ['secondaryDisplayProperties', input.secondaryDisplayProperties || []],
      ['requiredProperties', input.requiredProperties || []],
      ['searchableProperties', input.searchableProperties || []]
    ];

    for (const [field, names] of referenceChecks) {
      const missing = names.filter(name => name && !defined.has(name));
      if (missing.length > 0) {
        throw new BcpError(
          `${field} references properties that are not defined in this schema: ${missing.join(', ')}. ` +
            `Add them to the properties array first.`,
          'VALIDATION_ERROR',
          400
        );
      }
    }

    try {
      const response = await this.client.apiRequest({
        method: 'POST',
        path: objectSchemasPath(),
        body: input
      });

      return await this.parse<ObjectSchema>(
        response,
        `Failed to create object schema '${input.name}'`
      );
    } catch (error) {
      this.fail(error, `Failed to create object schema '${input.name}'`);
    }
  }

  /**
   * Updates a schema's labels, display properties or description.
   * The object's `name` cannot be changed after creation.
   */
  async updateSchema(objectType: string, input: UpdateSchemaInput): Promise<ObjectSchema> {
    this.checkInitialized();
    this.requireObjectType(objectType, 'updateSchema');

    if (!input || Object.keys(input).length === 0) {
      throw new BcpError('No schema changes supplied.', 'VALIDATION_ERROR', 400);
    }

    if ('name' in (input as Record<string, unknown>)) {
      throw new BcpError(
        'A custom object\'s name is immutable. Update labels instead — they control what is displayed.',
        'VALIDATION_ERROR',
        400
      );
    }

    try {
      const response = await this.client.apiRequest({
        method: 'PATCH',
        path: objectSchemasPath(`/${objectType}`),
        body: input
      });

      return await this.parse<ObjectSchema>(
        response,
        `Failed to update object schema '${objectType}'`
      );
    } catch (error) {
      this.fail(error, `Failed to update object schema '${objectType}'`);
    }
  }

  /**
   * Deletes a custom object type.
   *
   * This is portal-wide and affects every user of the account. HubSpot refuses
   * the call while records, associations or custom properties still exist.
   *
   * @param hardDelete - When true, the archived type is then purged, which frees
   *   its name for reuse. Without it the type stays archived and can be restored.
   *
   * ## `?archived=true` purges, it does not "delete harder"
   *
   * Verified live on 2026-08-05: `DELETE /schemas/{id}?archived=true` against a
   * *live* type fails with "Couldn't find soft-deleted object type(s)". The flag
   * selects an already-archived type to purge, so a permanent delete is two
   * calls — archive, then purge — not one call with a flag. Sending only the
   * flagged call, as this method originally did, could never succeed.
   */
  async deleteSchema(objectType: string, hardDelete: boolean = false): Promise<void> {
    this.checkInitialized();
    this.requireObjectType(objectType, 'deleteSchema');

    try {
      // Step 1 — archive. HubSpot refuses this while records, associations or
      // custom properties still reference the type, and that refusal is only
      // visible in the status code.
      const archived = await this.client.apiRequest({
        method: 'DELETE',
        path: objectSchemasPath(`/${objectType}`)
      });
      await this.parse<void>(archived, `Failed to delete object schema '${objectType}'`);

      if (!hardDelete) {
        return;
      }

      // Step 2 — purge the type just archived, freeing its name for reuse.
      const purged = await this.client.apiRequest({
        method: 'DELETE',
        path: objectSchemasPath(`/${objectType}?archived=true`)
      });
      await this.parse<void>(
        purged,
        `Archived object schema '${objectType}' but failed to purge it — the type is ` +
          `archived and its name is still reserved. Retry the delete to finish purging`
      );
    } catch (error) {
      this.fail(error, `Failed to delete object schema '${objectType}'`);
    }
  }

  /**
   * Adds an association definition between this object type and another.
   * Schemas can also declare associations at creation time via `associatedObjects`.
   */
  async createSchemaAssociation(
    objectType: string,
    toObjectTypeId: string,
    name?: string
  ): Promise<Record<string, any>> {
    this.checkInitialized();
    this.requireObjectType(objectType, 'createSchemaAssociation');
    this.requireObjectType(toObjectTypeId, 'createSchemaAssociation');

    try {
      const response = await this.client.apiRequest({
        method: 'POST',
        path: objectSchemasPath(`/${objectType}/associations`),
        body: {
          fromObjectTypeId: objectType,
          toObjectTypeId,
          ...(name && { name })
        }
      });

      return await this.parse<Record<string, any>>(
        response,
        `Failed to associate '${objectType}' with '${toObjectTypeId}'`
      );
    } catch (error) {
      this.fail(error, `Failed to associate '${objectType}' with '${toObjectTypeId}'`);
    }
  }

  //===========================================================================
  // Record operations
  //===========================================================================

  /** Creates a single custom object record, optionally with associations. */
  async createRecord(
    objectType: string,
    properties: Record<string, any>,
    associations: RecordAssociationInput[] = []
  ): Promise<CustomObjectRecord> {
    this.checkInitialized();
    this.requireObjectType(objectType, 'createRecord');

    if (!properties || Object.keys(properties).length === 0) {
      throw new BcpError('At least one property is required to create a record.', 'VALIDATION_ERROR', 400);
    }

    try {
      const response = await this.client.crm.objects.basicApi.create(objectType, {
        properties: this.stringifyProperties(properties),
        associations: associations.map(assoc => ({
          to: { id: assoc.toObjectId },
          types: [
            {
              associationCategory:
                (assoc.associationCategory as AssociationSpecAssociationCategoryEnum) ||
                AssociationSpecAssociationCategoryEnum.HubspotDefined,
              associationTypeId: assoc.associationTypeId
            }
          ]
        }))
      });

      return this.toRecord(response);
    } catch (error) {
      throw this.handleApiError(error, `Failed to create ${objectType} record`);
    }
  }

  /**
   * Retrieves a record by ID.
   *
   * @param idProperty - Read by a unique property instead of the record ID.
   *   Requires a property created with `hasUniqueValue: true`.
   */
  async getRecord(
    objectType: string,
    recordId: string,
    properties?: string[],
    associations?: string[],
    idProperty?: string
  ): Promise<CustomObjectRecord> {
    this.checkInitialized();
    this.requireObjectType(objectType, 'getRecord');

    if (!recordId) {
      throw new BcpError('recordId is required.', 'VALIDATION_ERROR', 400);
    }

    try {
      const response = await this.client.crm.objects.basicApi.getById(
        objectType,
        recordId,
        properties,
        undefined,
        associations,
        false,
        idProperty
      );

      return this.toRecord(response);
    } catch (error) {
      if (this.isNotFound(error)) {
        throw new BcpError(
          `No ${objectType} record found with ID '${recordId}'.`,
          'NOT_FOUND',
          404
        );
      }
      throw this.handleApiError(error, `Failed to get ${objectType} record`);
    }
  }

  /** Updates a record's properties. Omitted properties are left untouched. */
  async updateRecord(
    objectType: string,
    recordId: string,
    properties: Record<string, any>,
    idProperty?: string
  ): Promise<CustomObjectRecord> {
    this.checkInitialized();
    this.requireObjectType(objectType, 'updateRecord');

    if (!recordId) {
      throw new BcpError('recordId is required.', 'VALIDATION_ERROR', 400);
    }
    if (!properties || Object.keys(properties).length === 0) {
      throw new BcpError('At least one property is required to update a record.', 'VALIDATION_ERROR', 400);
    }

    try {
      const response = await this.client.crm.objects.basicApi.update(
        objectType,
        recordId,
        { properties: this.stringifyProperties(properties) },
        idProperty
      );

      return this.toRecord(response);
    } catch (error) {
      throw this.handleApiError(error, `Failed to update ${objectType} record '${recordId}'`);
    }
  }

  /**
   * Archives a record. HubSpot keeps archived records restorable for 90 days.
   */
  async deleteRecord(objectType: string, recordId: string): Promise<void> {
    this.checkInitialized();
    this.requireObjectType(objectType, 'deleteRecord');

    if (!recordId) {
      throw new BcpError('recordId is required.', 'VALIDATION_ERROR', 400);
    }

    try {
      await this.client.crm.objects.basicApi.archive(objectType, recordId);
    } catch (error) {
      throw this.handleApiError(error, `Failed to delete ${objectType} record '${recordId}'`);
    }
  }

  /** Lists records page by page using an opaque forward cursor. */
  async listRecords(
    objectType: string,
    limit: number = 10,
    after?: string,
    properties?: string[],
    associations?: string[]
  ): Promise<CustomObjectRecordPage> {
    this.checkInitialized();
    this.requireObjectType(objectType, 'listRecords');

    try {
      const response = await this.client.crm.objects.basicApi.getPage(
        objectType,
        limit,
        after,
        properties,
        undefined,
        associations,
        false
      );

      return {
        results: response.results.map(record => this.toRecord(record)),
        pagination: response.paging?.next ? { after: response.paging.next.after } : undefined
      };
    } catch (error) {
      throw this.handleApiError(error, `Failed to list ${objectType} records`);
    }
  }

  /**
   * Searches records.
   *
   * Note the CRM search API is rate limited to roughly 4 requests/second across
   * every object type in the account — it is a shared budget, not per-type.
   */
  async searchRecords(
    objectType: string,
    filterGroups: Array<Record<string, any>> = [],
    properties?: string[],
    limit: number = 10,
    after?: string,
    sorts?: Array<Record<string, any>>,
    query?: string
  ): Promise<CustomObjectRecordPage> {
    this.checkInitialized();
    this.requireObjectType(objectType, 'searchRecords');

    try {
      const searchRequest = {
        filterGroups: filterGroups.map(group => ({
          filters: (group.filters || []).map((filter: any) => ({
            propertyName: filter.propertyName,
            operator: filter.operator as FilterOperatorEnum,
            ...(filter.value !== undefined && { value: String(filter.value) }),
            ...(filter.values !== undefined && { values: filter.values.map(String) }),
            ...(filter.highValue !== undefined && { highValue: String(filter.highValue) })
          }))
        })),
        sorts: sorts || [],
        properties: properties || [],
        limit,
        after: after ?? '0',
        ...(query && { query })
      } as unknown as PublicObjectSearchRequest;

      const response = await this.client.crm.objects.searchApi.doSearch(objectType, searchRequest);

      return {
        results: response.results.map(record => this.toRecord(record)),
        total: response.total,
        pagination: response.paging?.next ? { after: response.paging.next.after } : undefined
      };
    } catch (error) {
      throw this.handleApiError(error, `Failed to search ${objectType} records`);
    }
  }

  /** Creates up to 100 records in one request. */
  async batchCreateRecords(
    objectType: string,
    inputs: Array<{ properties: Record<string, any> }>
  ): Promise<BatchRecordResult> {
    this.checkInitialized();
    this.requireObjectType(objectType, 'batchCreateRecords');
    this.requireBatchSize(inputs, 'batchCreateRecords');

    try {
      const response = await this.client.crm.objects.batchApi.create(objectType, {
        inputs: inputs.map(input => ({
          properties: this.stringifyProperties(input.properties),
          associations: []
        }))
      });

      return {
        status: String(response.status),
        results: (response.results || []).map(record => this.toRecord(record)),
        numErrors: (response as any).numErrors,
        errors: (response as any).errors
      };
    } catch (error) {
      throw this.handleApiError(error, `Failed to batch create ${objectType} records`);
    }
  }

  /** Reads up to 100 records by ID (or by a unique property via `idProperty`). */
  async batchReadRecords(
    objectType: string,
    recordIds: string[],
    properties?: string[],
    idProperty?: string
  ): Promise<BatchRecordResult> {
    this.checkInitialized();
    this.requireObjectType(objectType, 'batchReadRecords');
    this.requireBatchSize(recordIds, 'batchReadRecords');

    try {
      const response = await this.client.crm.objects.batchApi.read(objectType, {
        inputs: recordIds.map(id => ({ id })),
        properties: properties || [],
        propertiesWithHistory: [],
        ...(idProperty && { idProperty })
      });

      return {
        status: String(response.status),
        results: (response.results || []).map(record => this.toRecord(record)),
        numErrors: (response as any).numErrors,
        errors: (response as any).errors
      };
    } catch (error) {
      throw this.handleApiError(error, `Failed to batch read ${objectType} records`);
    }
  }

  /** True when an error represents a 404 from the API. */
  private isNotFound(error: unknown): boolean {
    if (error && typeof error === 'object') {
      const status = (error as any).status ?? (error as any).code;
      if (status === 404) return true;
    }
    const message = error instanceof Error ? error.message : String(error);
    return message.includes('404') || message.toLowerCase().includes('not found');
  }
}
