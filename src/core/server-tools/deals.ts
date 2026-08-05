/**
 * Deals Tool Registration (stdio server)
 * Location: src/core/server-tools/deals.ts
 *
 * Registers the deals tools on the stdio/DXT MCP server, supplied as a
 * mixin so it composes onto HubspotBCPServer without the registrar bodies
 * changing. See src/core/server.ts for how the pieces are assembled.
 */

import { z } from 'zod';
import { HubspotServerBase, Constructor } from './base.js';

export function DealsTools<TBase extends Constructor<HubspotServerBase>>(Base: TBase) {
  return class extends Base {
    registerDealsTools(): void {
      // Register the main Deals tool
      this.server.tool(
        'hubspotDeal',
        {
          operation: z.enum(['create', 'get', 'update', 'search', 'recent']).describe('Operation to perform'),
        
          // Parameters for create operation
          dealname: z.string().optional().describe('Deal name (required for create operation)'),
          pipeline: z.string().optional().describe('Pipeline ID the deal belongs to'),
          dealstage: this.createDealStageSchema().optional(),
          amount: z.string().optional().describe('Deal amount in currency'),
          closedate: z.string().optional().describe('Expected close date (ISO 8601 format: YYYY-MM-DD)'),
          description: z.string().optional().describe('Deal description'),
          hubspot_owner_id: z.string().optional().describe('HubSpot owner ID for the deal'),
        
          // Parameters for get/update operations
          id: z.string().optional().describe('Deal ID (required for get and update operations)'),
        
          // Parameters for search operation
          searchType: z.enum(['name', 'modifiedDate', 'custom']).optional().describe('Type of search to perform'),
          query: z.string().optional().describe('Search query (for name search) or ISO date string (for modifiedDate search)'),
          customSearch: z.object({
            filterGroups: z.array(z.object({
              filters: z.array(z.object({
                propertyName: z.string(),
                operator: z.string(),
                value: z.string()
              }))
            })),
            sorts: z.array(z.object({
              propertyName: z.string(),
              direction: z.enum(['ASCENDING', 'DESCENDING'])
            })).optional(),
            properties: z.array(z.string()).optional(),
            limit: z.number().optional(),
            after: z.number().optional()
          }).optional().describe('Custom search request (for advanced searches)'),
        
          // Parameters for batch operations
        
          // Common parameters
          limit: z.number().int().min(1).max(100).default(10).describe('Maximum number of results (for search and recent operations)'),
          properties: z.record(z.string()).optional().describe('Additional properties for create/update operations')
        },
        async (params) => {
          try {
            const { operation } = params;
          
            // Validate operation-specific parameters
            switch (operation) {
              case 'create':
                if (!params.dealname) {
                  throw new Error('Deal name is required for create operation');
                }
                if (!params.dealstage) {
                  throw new Error('Deal stage is required for create operation');
                }
                break;
              case 'get':
              case 'update':
                if (!params.id) {
                  throw new Error('Deal ID is required for get and update operations');
                }
                break;
              case 'search':
                if (!params.searchType) {
                  throw new Error('Search type is required for search operation');
                }
                if (params.searchType !== 'custom' && !params.query) {
                  throw new Error('Query is required for name and modifiedDate search');
                }
                if (params.searchType === 'custom' && !params.customSearch) {
                  throw new Error('customSearch object is required for custom search');
                }
                break;
            }
          
            // Dispatch to the appropriate operation
            let result;
            switch (operation) {
              case 'create':
                // Prepare deal properties
                const properties: Record<string, any> = {
                  dealname: params.dealname,
                  ...(params.pipeline && { pipeline: params.pipeline }),
                  ...(params.dealstage && { dealstage: params.dealstage }),
                  ...(params.amount && { amount: params.amount }),
                  ...(params.closedate && { closedate: params.closedate }),
                  ...(params.description && { description: params.description }),
                  ...(params.hubspot_owner_id && { hubspot_owner_id: params.hubspot_owner_id }),
                  ...(params.properties || {})
                };
              
                result = await this.apiClient.createDeal(properties);
                break;
              
              case 'get':
                result = await this.apiClient.getDeal(params.id as string);
                break;
              
              case 'update':
                // Prepare update properties
                const updateProps: Record<string, any> = {
                  ...(params.dealname && { dealname: params.dealname }),
                  ...(params.pipeline && { pipeline: params.pipeline }),
                  ...(params.dealstage && { dealstage: params.dealstage }),
                  ...(params.amount && { amount: params.amount }),
                  ...(params.closedate && { closedate: params.closedate }),
                  ...(params.description && { description: params.description }),
                  ...(params.hubspot_owner_id && { hubspot_owner_id: params.hubspot_owner_id }),
                  ...(params.properties || {})
                };
              
                result = await this.apiClient.updateDeal(params.id as string, updateProps);
                break;
              
              
              case 'search':
                if (params.searchType === 'name') {
                  result = await this.apiClient.searchDealsByName(params.query as string, params.limit);
                } else if (params.searchType === 'modifiedDate') {
                  const date = new Date(params.query as string);
                  if (isNaN(date.getTime())) {
                    throw new Error('Invalid date format. Please use ISO 8601 format.');
                  }
                  result = await this.apiClient.searchDealsByModifiedDate(date, params.limit);
                } else if (params.searchType === 'custom' && params.customSearch) {
                  result = await this.apiClient.searchDeals(params.customSearch);
                }
                break;
              
              case 'recent':
                result = await this.apiClient.getRecentDeals(params.limit);
                break;
              
              
              default:
                throw new Error(`Unknown operation: ${operation}`);
            }
          
            return {
              content: [{ type: 'text', text: JSON.stringify(result, null, 2) }]
            };
          } catch (error) {
            const errorMessage = error instanceof Error ? error.message : String(error);
            console.error(`DXT Error in operation:`, errorMessage);
            return {
              content: [{ type: 'text', text: `Error: ${errorMessage}` }],
              isError: true
            };
          }
        }
      );
    }

    /**
     * Register Quotes tools
     */
  };
}
