/**
 * Get Custom Object Record Tool
 *
 * Retrieves a single custom object record by ID, or by a unique property.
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
      description: 'The objectTypeId (e.g. "2-12345") of the custom object type.'
    },
    recordId: {
      type: 'string',
      description: 'The record ID, or the unique property value when idProperty is set.'
    },
    properties: {
      type: 'array',
      items: { type: 'string' },
      description: 'Property names to return. Omit to return the type\'s default property set.'
    },
    associations: {
      type: 'array',
      items: { type: 'string' },
      description: 'Object types whose associated record IDs should be returned, e.g. ["contacts","companies"].'
    },
    idProperty: {
      type: 'string',
      description:
        'Look the record up by this unique property instead of the record ID. The property must have been created with hasUniqueValue.'
    }
  },
  required: ['objectType', 'recordId']
};

export const tool: ToolDefinition = {
  name: 'getRecord',
  description:
    'Get a custom object record by ID, or by a unique property value using idProperty. Optionally returns associated record IDs.',
  inputSchema,
  handler: async params => {
    try {
      const service = await getCustomObjectsService();
      const record = await service.getRecord(
        params.objectType,
        params.recordId,
        params.properties,
        params.associations,
        params.idProperty
      );

      const response = {
        success: true,
        data: record,
        message: `Retrieved ${params.objectType} record ${record.id}.`
      };

      return enhanceResponse(response, 'getRecord', params, 'CustomObjects');
    } catch (error) {
      rethrowToolError(error, `Failed to get ${params.objectType} record '${params.recordId}'`);
    }
  }
};
