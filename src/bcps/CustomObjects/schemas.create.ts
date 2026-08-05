/**
 * Create Object Schema Tool
 *
 * Defines a new custom object type in the portal.
 * Part of the CustomObjects BCP.
 */

import { ToolDefinition, InputSchema } from '../../core/types.js';
import { enhanceResponse } from '../../core/response-enhancer.js';
import { getCustomObjectsService, rethrowToolError } from './customObjects.shared.js';

const inputSchema: InputSchema = {
  type: 'object',
  properties: {
    name: {
      type: 'string',
      description:
        'Internal object name, e.g. "car". Letters, numbers and underscores only, must start with a letter. PERMANENT — it cannot be changed after creation.'
    },
    labels: {
      type: 'object',
      description: 'Display labels for the object type.',
      properties: {
        singular: { type: 'string', description: 'Singular label, e.g. "Car"' },
        plural: { type: 'string', description: 'Plural label, e.g. "Cars"' }
      },
      required: ['singular', 'plural']
    },
    primaryDisplayProperty: {
      type: 'string',
      description:
        'Name of the property used as each record\'s title. Must be one of the properties defined below.'
    },
    properties: {
      type: 'array',
      description:
        'Property definitions for this object type. At least one is required, and it must include the primaryDisplayProperty.',
      items: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Internal property name, e.g. "vin"' },
          label: { type: 'string', description: 'Display label, e.g. "VIN"' },
          type: {
            type: 'string',
            enum: ['string', 'number', 'date', 'datetime', 'enumeration', 'bool'],
            description: 'Value type. Defaults to string.'
          },
          fieldType: {
            type: 'string',
            enum: ['text', 'textarea', 'number', 'date', 'select', 'radio', 'checkbox', 'booleancheckbox', 'file'],
            description: 'How the property is edited in the HubSpot UI. Defaults to text.'
          },
          description: { type: 'string', description: 'Property description' },
          groupName: { type: 'string', description: 'Property group to file this under' },
          hasUniqueValue: {
            type: 'boolean',
            description:
              'Enforce uniqueness. Unique properties can be used as idProperty to read or upsert records by an external ID.'
          },
          options: {
            type: 'array',
            description: 'Required for enumeration properties — the allowed values.',
            items: {
              type: 'object',
              properties: {
                label: { type: 'string', description: 'Display label' },
                value: { type: 'string', description: 'Stored value' },
                description: { type: 'string', description: 'Option description' },
                displayOrder: { type: 'number', description: 'Sort order' },
                hidden: { type: 'boolean', description: 'Hide from the UI' }
              },
              required: ['label', 'value']
            }
          }
        },
        required: ['name', 'label']
      }
    },
    requiredProperties: {
      type: 'array',
      items: { type: 'string' },
      description: 'Property names that must be supplied when creating a record.'
    },
    searchableProperties: {
      type: 'array',
      items: { type: 'string' },
      description: 'Property names indexed for HubSpot search.'
    },
    secondaryDisplayProperties: {
      type: 'array',
      items: { type: 'string' },
      description: 'Property names shown beneath the primary property on records.'
    },
    associatedObjects: {
      type: 'array',
      items: { type: 'string' },
      description:
        'Object type IDs this object may associate with, e.g. ["0-1"] for contacts, ["0-2"] for companies. Associations with emails, meetings, notes, tasks and calls are created automatically.'
    },
    description: { type: 'string', description: 'Description of the object type' },
    allowSensitiveProperties: {
      type: 'boolean',
      description: 'Allow properties holding sensitive data on this object type.'
    }
  },
  required: ['name', 'labels', 'primaryDisplayProperty', 'properties']
};

export const tool: ToolDefinition = {
  name: 'createSchema',
  description:
    'Define a new custom object type in HubSpot. The response contains the generated objectTypeId, which every record operation on this type requires. The object name is permanent.',
  inputSchema,
  handler: async params => {
    try {
      const service = await getCustomObjectsService();
      const schema = await service.createSchema({
        name: params.name,
        labels: params.labels,
        primaryDisplayProperty: params.primaryDisplayProperty,
        properties: params.properties,
        requiredProperties: params.requiredProperties,
        searchableProperties: params.searchableProperties,
        secondaryDisplayProperties: params.secondaryDisplayProperties,
        associatedObjects: params.associatedObjects,
        description: params.description,
        allowSensitiveProperties: params.allowSensitiveProperties
      });

      const response = {
        success: true,
        data: schema,
        message:
          `Created object type "${schema.labels?.singular || schema.name}" with objectTypeId ` +
          `${schema.objectTypeId}. Use that ID for all record operations on this type.`
      };

      return enhanceResponse(response, 'createSchema', params, 'CustomObjects');
    } catch (error) {
      rethrowToolError(error, `Failed to create object schema '${params.name}'`);
    }
  }
};
