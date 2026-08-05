/**
 * Delete Custom Object Record Tool
 *
 * Archives a single custom object record.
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
    recordId: { type: 'string', description: 'ID of the record to delete.' }
  },
  required: ['objectType', 'recordId']
};

export const tool: ToolDefinition = {
  name: 'deleteRecord',
  description:
    'Delete (archive) a custom object record. HubSpot keeps archived records restorable for 90 days. This affects one record, not the object type — use deleteSchema to remove a type.',
  inputSchema,
  handler: async params => {
    try {
      const service = await getCustomObjectsService();
      await service.deleteRecord(params.objectType, params.recordId);

      const response = {
        success: true,
        data: { objectType: params.objectType, recordId: params.recordId },
        message: `Deleted ${params.objectType} record ${params.recordId}. It is recoverable for 90 days.`
      };

      return enhanceResponse(response, 'deleteRecord', params, 'CustomObjects');
    } catch (error) {
      rethrowToolError(error, `Failed to delete ${params.objectType} record '${params.recordId}'`);
    }
  }
};
