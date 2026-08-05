/**
 * Search Custom Object Records Tool
 *
 * Filters records of a custom object type via the CRM search API.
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
    query: {
      type: 'string',
      description: 'Free-text search across the type\'s searchableProperties.'
    },
    filterGroups: {
      type: 'array',
      description:
        'Filter groups combined with OR; filters inside a group are combined with AND. Example: [{"filters":[{"propertyName":"make","operator":"EQ","value":"Honda"}]}]',
      items: {
        type: 'object',
        properties: {
          filters: {
            type: 'array',
            description: 'Filters ANDed together within this group.',
            items: {
              type: 'object',
              properties: {
                propertyName: { type: 'string', description: 'Property to filter on' },
                operator: {
                  type: 'string',
                  enum: [
                    'EQ', 'NEQ', 'LT', 'LTE', 'GT', 'GTE', 'BETWEEN', 'IN', 'NOT_IN',
                    'HAS_PROPERTY', 'NOT_HAS_PROPERTY', 'CONTAINS_TOKEN', 'NOT_CONTAINS_TOKEN'
                  ],
                  description: 'Comparison operator'
                },
                value: { type: 'string', description: 'Value for single-value operators' },
                values: {
                  type: 'array',
                  items: { type: 'string' },
                  description: 'Values for IN and NOT_IN'
                },
                highValue: { type: 'string', description: 'Upper bound for BETWEEN' }
              },
              required: ['propertyName', 'operator']
            }
          }
        },
        required: ['filters']
      }
    },
    properties: {
      type: 'array',
      items: { type: 'string' },
      description: 'Property names to return on each match.'
    },
    sorts: {
      type: 'array',
      description: 'Sort order, e.g. [{"propertyName":"createdate","direction":"DESCENDING"}]',
      items: {
        type: 'object',
        properties: {
          propertyName: { type: 'string', description: 'Property to sort by' },
          direction: {
            type: 'string',
            enum: ['ASCENDING', 'DESCENDING'],
            description: 'Sort direction'
          }
        },
        required: ['propertyName', 'direction']
      }
    },
    limit: { type: 'number', description: 'Maximum results per page (1-100). Defaults to 10.' },
    after: { type: 'string', description: 'Pagination cursor from a previous response.' }
  },
  required: ['objectType']
};

export const tool: ToolDefinition = {
  name: 'searchRecords',
  description:
    'Search records of a custom object type by property filters or free text. Note the CRM search API is limited to about 4 requests/second across the whole portal, so prefer one precise search over many narrow ones.',
  inputSchema,
  handler: async params => {
    try {
      const service = await getCustomObjectsService();
      const page = await service.searchRecords(
        params.objectType,
        params.filterGroups || [],
        params.properties,
        params.limit ?? 10,
        params.after,
        params.sorts,
        params.query
      );

      const response = {
        success: true,
        data: page,
        message: `Found ${page.results.length} matching record(s)${
          page.total !== undefined ? ` of ${page.total} total` : ''
        }.`
      };

      return enhanceResponse(response, 'searchRecords', params, 'CustomObjects');
    } catch (error) {
      rethrowToolError(error, `Failed to search ${params.objectType} records`);
    }
  }
};
