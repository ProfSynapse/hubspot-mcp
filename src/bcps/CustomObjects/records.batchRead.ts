/**
 * Batch Read Custom Object Records Tool
 *
 * Reads up to 100 records of a custom object type in one request.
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
    recordIds: {
      type: 'array',
      items: { type: 'string' },
      description: `Record IDs to read — or unique property values when idProperty is set. Maximum ${BATCH_LIMIT} per request.`
    },
    properties: {
      type: 'array',
      items: { type: 'string' },
      description: 'Property names to return on each record.'
    },
    idProperty: {
      type: 'string',
      description:
        'Treat recordIds as values of this unique property rather than record IDs. Useful for looking records up by an external system\'s ID.'
    }
  },
  required: ['objectType', 'recordIds']
};

export const tool: ToolDefinition = {
  name: 'batchReadRecords',
  description: `Read up to ${BATCH_LIMIT} custom object records in a single request, by record ID or by a unique property. Far cheaper than repeated getRecord calls.`,
  inputSchema,
  handler: async params => {
    try {
      const service = await getCustomObjectsService();
      const result = await service.batchReadRecords(
        params.objectType,
        params.recordIds,
        params.properties,
        params.idProperty
      );

      const response = {
        success: true,
        data: result,
        message: result.numErrors
          ? `Read ${result.results.length} record(s) with ${result.numErrors} error(s) — see errors for details.`
          : `Read ${result.results.length} ${params.objectType} record(s).`
      };

      return enhanceResponse(response, 'batchReadRecords', params, 'CustomObjects');
    } catch (error) {
      rethrowToolError(error, `Failed to batch read ${params.objectType} records`);
    }
  }
};
