/**
 * List Object Schemas Tool
 *
 * Lists custom object type definitions in the portal. This is the discovery
 * entry point for the whole domain — every record operation needs an
 * objectTypeId, and this is where they come from.
 * Part of the CustomObjects BCP.
 */

import { ToolDefinition, InputSchema } from '../../core/types.js';
import { enhanceResponse } from '../../core/response-enhancer.js';
import { getCustomObjectsService, rethrowToolError } from './customObjects.shared.js';

const inputSchema: InputSchema = {
  type: 'object',
  properties: {
    includeStandard: {
      type: 'boolean',
      description:
        'Passed through to the API as ?includeStandard. Verified against a live portal on 2026-08-05: HubSpot returns only custom object types regardless of this flag. To read a standard object type, call getSchema directly with "contacts", "companies", "0-1", etc.'
    }
  },
  required: []
};

export const tool: ToolDefinition = {
  name: 'listSchemas',
  description:
    'List custom object type definitions in this HubSpot portal. Start here to discover the objectTypeId (e.g. "2-12345") that every other CustomObjects operation needs.',
  inputSchema,
  handler: async params => {
    try {
      const service = await getCustomObjectsService();
      const schemas = await service.listSchemas(params.includeStandard === true);

      // Return a compact summary — full schemas carry every property definition
      // and are far too large to be useful as a listing.
      const summary = schemas.map(schema => ({
        objectTypeId: schema.objectTypeId,
        fullyQualifiedName: schema.fullyQualifiedName,
        name: schema.name,
        labels: schema.labels,
        primaryDisplayProperty: schema.primaryDisplayProperty,
        propertyCount: schema.properties?.length ?? 0,
        archived: schema.archived
      }));

      const response = {
        success: true,
        data: summary,
        message:
          summary.length === 0
            ? 'No custom object types are defined in this portal.'
            : `Found ${summary.length} object type(s).`
      };

      return enhanceResponse(response, 'listSchemas', params, 'CustomObjects');
    } catch (error) {
      rethrowToolError(error, 'Failed to list object schemas');
    }
  }
};
