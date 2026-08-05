/**
 * List Custom Object Records Tool
 *
 * Pages through records of a custom object type.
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
    limit: {
      type: 'number',
      description: 'Records per page (1-100). Defaults to 10.'
    },
    after: {
      type: 'string',
      description: 'Pagination cursor from the previous response\'s pagination.after. Omit for the first page.'
    },
    properties: {
      type: 'array',
      items: { type: 'string' },
      description: 'Property names to return. Omit for the type\'s default property set.'
    },
    associations: {
      type: 'array',
      items: { type: 'string' },
      description: 'Object types whose associated record IDs should be returned.'
    }
  },
  required: ['objectType']
};

export const tool: ToolDefinition = {
  name: 'listRecords',
  description:
    'List records of a custom object type, one page at a time. Use searchRecords instead when filtering by property values.',
  inputSchema,
  handler: async params => {
    try {
      const service = await getCustomObjectsService();
      const page = await service.listRecords(
        params.objectType,
        params.limit ?? 10,
        params.after,
        params.properties,
        params.associations
      );

      const response = {
        success: true,
        data: page,
        message: page.pagination?.after
          ? `Retrieved ${page.results.length} record(s). More available — pass after="${page.pagination.after}" for the next page.`
          : `Retrieved ${page.results.length} record(s). No further pages.`
      };

      return enhanceResponse(response, 'listRecords', params, 'CustomObjects');
    } catch (error) {
      rethrowToolError(error, `Failed to list ${params.objectType} records`);
    }
  }
};
