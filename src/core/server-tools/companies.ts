/**
 * Companies Tool Registration (stdio server)
 * Location: src/core/server-tools/companies.ts
 *
 * Registers the companies tools on the stdio/DXT MCP server, supplied as a
 * mixin so it composes onto HubspotBCPServer without the registrar bodies
 * changing. See src/core/server.ts for how the pieces are assembled.
 */

import { z } from 'zod';
import { HubspotServerBase, Constructor } from './base.js';

export function CompaniesTools<TBase extends Constructor<HubspotServerBase>>(Base: TBase) {
  return class extends Base {
  
    /**
     * Register Companies tools
     */
    registerCompaniesTools(): void {
      // Register the main Companies tool
      this.server.tool(
        'hubspotCompany',
        {
          operation: z.enum(['create', 'get', 'update', 'search', 'recent']).describe('Operation to perform'),
        
          // Parameters for create operation
          name: z.string().min(1).optional().describe('Company name (required for create operation)'),
          domain: z.string().optional().describe('Company domain (optional for create, required for search by domain)'),
          industry: z.string().optional().describe('Company industry'),
          description: z.string().optional().describe('Company description'),
        
          // Parameters for get/update operations
          id: z.string().optional().describe('Company ID (required for get and update operations)'),
        
          // Parameters for search operation
          searchType: z.enum(['name', 'domain']).optional().describe('Type of search to perform (required for search operation)'),
          searchTerm: z.string().optional().describe('Term to search for (required for search operation)'),
        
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
                if (!params.name) {
                  throw new Error('Company name is required for create operation');
                }
                break;
              case 'get':
              case 'update':
                if (!params.id) {
                  throw new Error('Company ID is required for get and update operations');
                }
                break;
              case 'search':
                if (!params.searchType) {
                  throw new Error('Search type is required for search operation');
                }
                if (!params.searchTerm) {
                  throw new Error('Search term is required for search operation');
                }
                break;
            }
          
            // Dispatch to the appropriate operation
            let result;
            switch (operation) {
              case 'create':
                // Prepare company properties
                const properties: Record<string, any> = {
                  name: params.name,
                  ...(params.domain && { domain: params.domain }),
                  ...(params.industry && { industry: params.industry }),
                  ...(params.description && { description: params.description }),
                  ...(params.properties || {})
                };
              
                result = await this.apiClient.createCompany(properties);
                break;
              
              case 'get':
                result = await this.apiClient.getCompany(params.id as string);
                break;
              
              case 'update':
                // Prepare update properties
                const updateProps: Record<string, any> = {
                  ...(params.name && { name: params.name }),
                  ...(params.domain && { domain: params.domain }),
                  ...(params.industry && { industry: params.industry }),
                  ...(params.description && { description: params.description }),
                  ...(params.properties || {})
                };
              
                result = await this.apiClient.updateCompany(params.id as string, updateProps);
                break;
              
              
              case 'search':
                if (params.searchType === 'domain') {
                  result = await this.apiClient.searchCompaniesByDomain(
                    params.searchTerm as string,
                    params.limit
                  );
                } else {
                  result = await this.apiClient.searchCompaniesByName(
                    params.searchTerm as string,
                    params.limit
                  );
                }
                break;
              
              case 'recent':
                result = await this.apiClient.getRecentCompanies(params.limit);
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
     * Register Contacts tools
     */
  };
}
