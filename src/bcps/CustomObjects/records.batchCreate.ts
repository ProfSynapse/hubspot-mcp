/**
 * Batch Create Custom Object Records Tool
 *
 * Creates up to 100 records of a custom object type in one request.
 * Part of the CustomObjects BCP.
 */

import { ToolDefinition, InputSchema } from '../../core/types.js';
import { enhanceResponse } from '../../core/response-enhancer.js';
import { getCustomObjectsService, rethrowToolError } from './customObjects.shared.js';
import { BATCH_LIMIT } from './customObjects.types.js';

const inputSchema: InputSchema = {
  type: 'object',
  properties: {
    objectType: {
      type: 'string',
      description: 'The objectTypeId (e.g. "2-12345") of the custom object type.'
    },
    inputs: {
      type: 'array',
      description: `Records to create. Maximum ${BATCH_LIMIT} per request — split larger sets into chunks.`,
      items: {
        type: 'object',
        properties: {
          properties: {
            type: 'object',
            description: 'Property values keyed by internal property name.',
            properties: {}
          }
        },
        required: ['properties']
      }
    }
  },
  required: ['objectType', 'inputs']
};

export const tool: ToolDefinition = {
  name: 'batchCreateRecords',
  description: `Create up to ${BATCH_LIMIT} custom object records in a single request. Partial success is possible — check numErrors and errors in the response.`,
  inputSchema,
  handler: async params => {
    try {
      const service = await getCustomObjectsService();
      const result = await service.batchCreateRecords(params.objectType, params.inputs);

      const response = {
        success: true,
        data: result,
        message: result.numErrors
          ? `Created ${result.results.length} record(s) with ${result.numErrors} error(s) — see errors for details.`
          : `Created ${result.results.length} ${params.objectType} record(s).`
      };

      return enhanceResponse(response, 'batchCreateRecords', params, 'CustomObjects');
    } catch (error) {
      rethrowToolError(error, `Failed to batch create ${params.objectType} records`);
    }
  }
};
