/**
 * Products Tool Registration (stdio server)
 * Location: src/core/server-tools/products.ts
 *
 * Registers the products tools on the stdio/DXT MCP server, supplied as a
 * mixin so it composes onto HubspotBCPServer without the registrar bodies
 * changing. See src/core/server.ts for how the pieces are assembled.
 */

import { z } from 'zod';
import { HubspotServerBase, Constructor } from './base.js';

export function ProductsTools<TBase extends Constructor<HubspotServerBase>>(Base: TBase) {
  return class extends Base {
    registerProductsTools(): void {
      // Register the main Products tool
      this.server.tool(
        'hubspotProduct',
        {
          operation: z.enum(['list', 'search', 'get']).describe('Operation to perform'),
        
          // Parameters for get operation
          id: z.string().optional().describe('Product ID (required for get operation)'),
        
          // Parameters for search operation
          name: z.string().optional().describe('Product name to search for (required for search operation)'),
        
          // Common parameters
          limit: z.number().int().min(1).max(100).default(10).describe('Maximum number of results (for list operation)')
        },
        async (params) => {
          try {
            const { operation } = params;
          
            // Validate operation-specific parameters
            switch (operation) {
              case 'get':
                if (!params.id) {
                  throw new Error('Product ID is required for get operation');
                }
                break;
              case 'search':
                if (!params.name) {
                  throw new Error('Product name is required for search operation');
                }
                break;
            }
          
            // Dispatch to the appropriate operation using the Products BCP
            const { productTools } = await import('../../bcps/Products/index.js');
          
            // Find the appropriate tool based on operation
            let tool;
            switch (operation) {
              case 'list':
                tool = productTools.list;
                break;
              case 'search':
                tool = productTools.search;
                break;
              case 'get':
                tool = productTools.get;
                break;
              default:
                throw new Error(`Unknown operation: ${operation}`);
            }
          
            if (!tool || !tool.handler) {
              throw new Error(`Tool handler not found for operation: ${operation}`);
            }
          
            // Execute the tool handler
            const result = await tool.handler(params);
          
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
     * Register Properties tools
     */
  };
}
