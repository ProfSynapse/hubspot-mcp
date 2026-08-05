/**
 * Update Custom Object Record Tool
 *
 * Updates properties on an existing custom object record.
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
      type: 'object',
      description:
        'Properties to change, keyed by internal property name. Properties not listed here are left untouched.',
      properties: {}
    },
    idProperty: {
      type: 'string',
      description: 'Address the record by this unique property instead of the record ID.'
    }
  },
  required: ['objectType', 'recordId', 'properties']
};

export const tool: ToolDefinition = {
  name: 'updateRecord',
  description:
    'Update properties on a custom object record. This is a partial update — only the properties supplied are changed.',
  inputSchema,
  handler: async params => {
    try {
      const service = await getCustomObjectsService();
      const record = await service.updateRecord(
        params.objectType,
        params.recordId,
        params.properties,
        params.idProperty
      );

      const response = {
        success: true,
        data: record,
        message: `Updated ${params.objectType} record ${record.id}.`
      };

      return enhanceResponse(response, 'updateRecord', params, 'CustomObjects');
    } catch (error) {
      rethrowToolError(error, `Failed to update ${params.objectType} record '${params.recordId}'`);
    }
  }
};
