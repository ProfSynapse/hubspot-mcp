/**
 * Get Object Schema Tool
 *
 * Retrieves the full definition of one custom object type, including every
 * property and association. Use this before writing records so property names
 * and types are known rather than guessed.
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
      description:
        'The objectTypeId (e.g. "2-12345") or fullyQualifiedName (e.g. "p1234567_car") of the object type. Use listSchemas to discover custom types. Standard types also work here by name or ID — "contacts", "companies", "0-1", "0-2" — which is the way to inspect a standard object\'s properties, since listSchemas does not return them.'
    }
  },
  required: ['objectType']
};

export const tool: ToolDefinition = {
  name: 'getSchema',
  description:
    'Get the full definition of a custom object type, including its properties, labels and associations. Use this to learn valid property names before creating or updating records.',
  inputSchema,
  handler: async params => {
    try {
      const service = await getCustomObjectsService();
      const schema = await service.getSchema(params.objectType);

      const response = {
        success: true,
        data: schema,
        message: `Retrieved schema for ${schema.labels?.singular || schema.name} (${schema.objectTypeId}).`
      };

      return enhanceResponse(response, 'getSchema', params, 'CustomObjects');
    } catch (error) {
      rethrowToolError(error, `Failed to get object schema '${params.objectType}'`);
    }
  }
};
