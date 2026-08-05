/**
 * Create Custom Object Record Tool
 *
 * Creates a single record of a custom object type, optionally associating it
 * with existing CRM records.
 * Part of the CustomObjects BCP.
 */

import { ToolDefinition, InputSchema } from '../../core/types.js';
import { enhanceResponse } from '../../core/response-enhancer.js';
import { getCustomObjectsService, rethrowToolError } from './customObjects.shared.js';

const inputSchema: InputSchema = {
  type: 'object',
  properties: {
    objectType: {
      type: 'string',
      description: 'The objectTypeId (e.g. "2-12345") of the custom object type. Use listSchemas to discover it.'
    },
    properties: {
      type: 'object',
      description:
        'Property values keyed by internal property name, e.g. {"model":"Civic","year":"2024"}. Use getSchema to see valid names.',
      properties: {}
    },
    associations: {
      type: 'array',
      description: 'Records to associate with the new record at creation time.',
      items: {
        type: 'object',
        properties: {
          toObjectType: {
            type: 'string',
            description: 'Target object type, e.g. "contacts", "companies", or another objectTypeId.'
          },
          toObjectId: { type: 'string', description: 'ID of the record to associate with' },
          associationTypeId: {
            type: 'number',
            description: 'Numeric association type ID. Use the Associations domain getAssociationTypes operation to look it up.'
          },
          associationCategory: {
            type: 'string',
            enum: ['HUBSPOT_DEFINED', 'USER_DEFINED', 'INTEGRATOR_DEFINED'],
            description: 'Association category. Defaults to HUBSPOT_DEFINED.'
          }
        },
        required: ['toObjectType', 'toObjectId', 'associationTypeId']
      }
    }
  },
  required: ['objectType', 'properties']
};

export const tool: ToolDefinition = {
  name: 'createRecord',
  description:
    'Create a record of a custom object type. Property names must match the object type\'s schema — call getSchema first if they are not already known.',
  inputSchema,
  handler: async params => {
    try {
      const service = await getCustomObjectsService();
      const record = await service.createRecord(
        params.objectType,
        params.properties,
        params.associations || []
      );

      const response = {
        success: true,
        data: record,
        message: `Created ${params.objectType} record ${record.id}.`
      };

      return enhanceResponse(response, 'createRecord', params, 'CustomObjects');
    } catch (error) {
      rethrowToolError(error, `Failed to create ${params.objectType} record`);
    }
  }
};
