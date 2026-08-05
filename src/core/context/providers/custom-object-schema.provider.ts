/**
 * Custom Object Schema Context Provider
 *
 * Supplies the portal's actual custom object types as schema context, so
 * `hubspot_getTools` can present real objectTypeId values instead of leaving a
 * caller to guess an opaque ID like "2-12345".
 *
 * Used by:
 * - src/core/context/registry.ts (via ContextRegistry registration)
 * - src/http-server-sdk.ts (provider wiring at startup)
 */

import { BaseContextProvider, SchemaContext, ContextProviderError } from '../types.js';
import { CustomObjectsService } from '../../../bcps/CustomObjects/customObjects.service.js';
import { STANDARD_OBJECT_TYPE_IDS } from '../../../bcps/CustomObjects/customObjects.types.js';
import { createLogger } from '../../../utils/logger.js';

const logger = createLogger({
  level: 'info',
  environment: 'development',
  serviceName: 'custom-object-schema-provider',
  version: '0.1.0'
});

/**
 * Context provider for custom object type IDs.
 */
export class CustomObjectSchemaContextProvider extends BaseContextProvider {
  readonly domain = 'CustomObjects';
  readonly fields = ['objectType', 'associatedObjects'];
  readonly name = 'CustomObjectSchemaContextProvider';

  private schemas: Array<{
    objectTypeId: string;
    fullyQualifiedName: string;
    name: string;
    singular: string;
    plural: string;
  }> = [];

  /**
   * Fetches the portal's custom object schemas.
   *
   * Unlike the deal pipeline provider this is optional: plenty of portals have
   * no custom objects at all, and an empty list is a legitimate state rather
   * than a startup failure.
   */
  async initialize(apiKey: string): Promise<void> {
    try {
      logger.info('Initializing Custom Object Schema Context Provider...');

      const service = new CustomObjectsService({ hubspotAccessToken: apiKey });
      await service.init();

      const schemas = await service.listSchemas(false);
      this.schemas = schemas
        .filter(schema => !schema.archived)
        .map(schema => ({
          objectTypeId: schema.objectTypeId,
          fullyQualifiedName: schema.fullyQualifiedName,
          name: schema.name,
          singular: schema.labels?.singular || schema.name,
          plural: schema.labels?.plural || schema.name
        }));

      this.setInitialized(true);

      if (this.schemas.length === 0) {
        logger.info('No custom object types defined in this portal.');
      } else {
        logger.info(
          `Found ${this.schemas.length} custom object type(s): ` +
            this.schemas.map(s => `${s.singular} (${s.objectTypeId})`).join(', ')
        );
      }
      logger.info('✅ Custom Object Schema Context Provider initialized successfully');
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      logger.error(`❌ Failed to initialize Custom Object Schema Context Provider: ${errorMessage}`);
      throw new ContextProviderError(this.name, errorMessage, error as Error);
    }
  }

  getContext(): SchemaContext[] {
    if (!this.isInitialized()) {
      return [];
    }

    return [this.getObjectTypeContext(), this.getAssociatedObjectsContext()];
  }

  /** The portal's custom object types, keyed by the ID record operations take. */
  private getObjectTypeContext(): SchemaContext {
    return {
      field: 'objectType',
      values: this.schemas.map(schema => ({
        value: schema.objectTypeId,
        label: schema.singular,
        description: `${schema.plural} — fullyQualifiedName: ${schema.fullyQualifiedName}`
      })),
      description: 'Custom object types defined in this portal',
      required: true
    };
  }

  /**
   * Valid association targets: the standard CRM objects plus every custom type.
   * A custom object can be associated with another custom object, so both
   * belong in this list.
   */
  private getAssociatedObjectsContext(): SchemaContext {
    const standard = Object.entries(STANDARD_OBJECT_TYPE_IDS).map(([name, id]) => ({
      value: id,
      label: name,
      description: 'Standard HubSpot object'
    }));

    const custom = this.schemas.map(schema => ({
      value: schema.objectTypeId,
      label: schema.singular,
      description: 'Custom object'
    }));

    return {
      field: 'associatedObjects',
      values: [...standard, ...custom],
      description: 'Object type IDs a custom object may be associated with',
      required: false
    };
  }

  /**
   * Optional — a portal with no custom objects is normal, and this server must
   * still start for the other twelve domains.
   */
  isRequired(): boolean {
    return false;
  }

  /** Schemas discovered at startup, for validation and diagnostics. */
  getSchemasInfo(): Array<{ objectTypeId: string; name: string; label: string }> {
    return this.schemas.map(schema => ({
      objectTypeId: schema.objectTypeId,
      name: schema.name,
      label: schema.singular
    }));
  }
}
