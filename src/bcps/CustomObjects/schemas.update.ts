/**
 * Update Object Schema Tool
 *
 * Changes a custom object type's labels, display properties or description.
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
      description: 'The objectTypeId (e.g. "2-12345") or fullyQualifiedName of the object type to update.'
    },
    labels: {
      type: 'object',
      description: 'New display labels.',
      properties: {
        singular: { type: 'string', description: 'Singular label' },
        plural: { type: 'string', description: 'Plural label' }
      },
      required: ['singular', 'plural']
    },
    primaryDisplayProperty: {
      type: 'string',
      description: 'Property used as the record title. Must already exist on the object type.'
    },
    requiredProperties: {
      type: 'array',
      items: { type: 'string' },
      description: 'Property names required when creating a record. Must already exist on the object type.'
    },
    searchableProperties: {
      type: 'array',
      items: { type: 'string' },
      description: 'Property names indexed for search. Must already exist on the object type.'
    },
    secondaryDisplayProperties: {
      type: 'array',
      items: { type: 'string' },
      description: 'Property names shown beneath the primary property. Must already exist on the object type.'
    },
    description: { type: 'string', description: 'New description' },
    restorable: { type: 'boolean', description: 'Whether the object type can be restored after deletion.' }
  },
  required: ['objectType']
};

export const tool: ToolDefinition = {
  name: 'updateSchema',
  description:
    'Update a custom object type\'s labels, display properties or description. The object\'s internal name cannot be changed. New properties must be created before they can be referenced here.',
  inputSchema,
  handler: async params => {
    try {
      const { objectType, ...changes } = params;

      // Drop keys the caller omitted so a PATCH never blanks a field by accident.
      const body = Object.fromEntries(
        Object.entries(changes).filter(([, value]) => value !== undefined)
      );

      const service = await getCustomObjectsService();
      const schema = await service.updateSchema(objectType, body);

      const response = {
        success: true,
        data: schema,
        message: `Updated object type ${schema.objectTypeId} (${schema.labels?.singular || schema.name}).`
      };

      return enhanceResponse(response, 'updateSchema', params, 'CustomObjects');
    } catch (error) {
      rethrowToolError(error, `Failed to update object schema '${params.objectType}'`);
    }
  }
};
