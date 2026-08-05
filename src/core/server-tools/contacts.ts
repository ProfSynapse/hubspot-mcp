/**
 * Contacts Tool Registration (stdio server)
 * Location: src/core/server-tools/contacts.ts
 *
 * Registers the contacts tools on the stdio/DXT MCP server, supplied as a
 * mixin so it composes onto HubspotBCPServer without the registrar bodies
 * changing. See src/core/server.ts for how the pieces are assembled.
 */

import { z } from 'zod';
import { HubspotServerBase, Constructor } from './base.js';

export function ContactsTools<TBase extends Constructor<HubspotServerBase>>(Base: TBase) {
  return class extends Base {
    registerContactsTools(): void {
      // Register the main Contacts tool
      this.server.tool(
        'hubspotContact',
        {
          operation: z.enum(['create', 'get', 'update', 'search', 'recent']).describe('Operation to perform'),
        
          // Parameters for create operation
          email: z.string().email().optional().describe('Contact email address (required for create operation)'),
          firstName: z.string().optional().describe('Contact first name'),
          lastName: z.string().optional().describe('Contact last name'),
          phone: z.string().optional().describe('Contact phone number'),
          company: z.string().optional().describe('Contact company name'),
        
          // Parameters for get/update operations
          id: z.string().optional().describe('Contact ID (required for get and update operations)'),
        
          // Parameters for search operation
          searchType: z.enum(['email', 'name']).optional().describe('Type of search to perform (required for search operation)'),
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
                if (!params.email) {
                  throw new Error('Contact email is required for create operation');
                }
                break;
              case 'get':
              case 'update':
                if (!params.id) {
                  throw new Error('Contact ID is required for get and update operations');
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
                // Prepare contact properties
                const properties: Record<string, any> = {
                  email: params.email,
                  ...(params.firstName && { firstname: params.firstName }),
                  ...(params.lastName && { lastname: params.lastName }),
                  ...(params.phone && { phone: params.phone }),
                  ...(params.company && { company: params.company }),
                  ...(params.properties || {})
                };
              
                result = await this.apiClient.createContact(properties);
                break;
              
              case 'get':
                result = await this.apiClient.getContact(params.id as string);
                break;
              
              case 'update':
                // Prepare update properties
                const updateProps: Record<string, any> = {
                  ...(params.email && { email: params.email }),
                  ...(params.firstName && { firstname: params.firstName }),
                  ...(params.lastName && { lastname: params.lastName }),
                  ...(params.phone && { phone: params.phone }),
                  ...(params.company && { company: params.company }),
                  ...(params.properties || {})
                };
              
                result = await this.apiClient.updateContact(params.id as string, updateProps);
                break;
              
              
              case 'search':
                if (params.searchType === 'email') {
                  result = await this.apiClient.searchContactsByEmail(
                    params.searchTerm as string,
                    params.limit
                  );
                } else {
                  result = await this.apiClient.searchContactsByName(
                    params.searchTerm as string,
                    params.limit
                  );
                }
                break;
              
              case 'recent':
                result = await this.apiClient.getRecentContacts(params.limit);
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
     * Register Notes tools
     */
  };
}
