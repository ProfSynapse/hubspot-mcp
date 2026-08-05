/**
 * Quotes Tool Registration (stdio server)
 * Location: src/core/server-tools/quotes.ts
 *
 * Registers the quotes tools on the stdio/DXT MCP server, supplied as a
 * mixin so it composes onto HubspotBCPServer without the registrar bodies
 * changing. See src/core/server.ts for how the pieces are assembled.
 */

import { z } from 'zod';
import { HubspotServerBase, Constructor } from './base.js';

export function QuotesTools<TBase extends Constructor<HubspotServerBase>>(Base: TBase) {
  return class extends Base {
    registerQuotesTools(): void {
      // Register the main Quotes tool
      this.server.tool(
        'hubspotQuote',
        {
          operation: z.enum(['create', 'get', 'update', 'search', 'recent', 'addLineItem', 'listLineItems', 'updateLineItem', 'removeLineItem']).describe('Operation to perform'),
        
          // Parameters for create operation
          title: z.string().optional().describe('Quote title (required for create operation)'),
          expirationDate: z.string().optional().describe('Quote expiration date (ISO 8601 format)'),
          status: z.enum(['DRAFT', 'APPROVAL_NOT_NEEDED', 'PENDING_APPROVAL', 'APPROVED', 'REJECTED', 'PENDING_BUYER_ACTION', 'ACCEPTED', 'DECLINED', 'LOST', 'WON']).optional().describe('Quote status'),
          currency: z.string().optional().describe('Currency code (e.g., USD, EUR, GBP)'),
          language: z.string().optional().describe('Language code (e.g., en, es, fr)'),
          locale: z.string().optional().describe('Locale code (e.g., en-US, es-MX)'),
          senderCompanyName: z.string().optional().describe('Sender company name'),
          senderCompanyAddress: z.string().optional().describe('Sender company address'),
          senderCompanyCity: z.string().optional().describe('Sender company city'),
          senderCompanyState: z.string().optional().describe('Sender company state/province'),
          senderCompanyZip: z.string().optional().describe('Sender company postal code'),
          senderCompanyCountry: z.string().optional().describe('Sender company country'),
          senderFirstName: z.string().optional().describe('Sender first name'),
          senderLastName: z.string().optional().describe('Sender last name'),
          senderEmail: z.string().optional().describe('Sender email address'),
          senderPhone: z.string().optional().describe('Sender phone number'),
          senderJobTitle: z.string().optional().describe('Sender job title'),
        
          // Parameters for get/update operations
          id: z.string().optional().describe('Quote ID (required for get and update operations)'),
        
          // Parameters for search operation
          searchType: z.enum(['title', 'status']).optional().describe('Type of search to perform'),
          searchTerm: z.string().optional().describe('Search term (title text for title search, or status value for status search)'),
        
          // Common parameters
          limit: z.number().int().min(1).max(100).default(10).describe('Maximum number of results (for search and recent operations)'),
        
          // Line item parameters
          quoteId: z.string().optional().describe('Quote ID (required for addLineItem, listLineItems, removeLineItem operations)'),
          lineItemId: z.string().optional().describe('Line item ID (required for updateLineItem, removeLineItem operations)'),
          name: z.string().optional().describe('Line item name (required for addLineItem)'),
          productId: z.string().optional().describe('Product ID from HubSpot product library'),
          quantity: z.number().optional().describe('Quantity for line item'),
          price: z.number().optional().describe('Unit price for line item'),
          discount: z.number().optional().describe('Discount amount for line item'),
          discountPercentage: z.number().optional().describe('Discount percentage (0-100)'),
          termInMonths: z.number().optional().describe('Term length in months for recurring items'),
          recurringBillingPeriod: z.enum(['monthly', 'quarterly', 'semiannually', 'annually', 'per_two_years', 'per_three_years']).optional().describe('Recurring billing period'),
          description: z.string().optional().describe('Line item description')
        },
        async (params) => {
          try {
            const { operation } = params;
          
            // Dispatch to the appropriate operation using the Quotes BCP
            const { bcp } = await import('../../bcps/Quotes/index.js');
          
            // Find the appropriate tool based on operation
            let toolName;
            switch (operation) {
              case 'create':
                toolName = 'create';
                if (!params.title) {
                  throw new Error('Quote title is required for create operation');
                }
                break;
              case 'get':
                toolName = 'get';
                if (!params.id) {
                  throw new Error('Quote ID is required for get operation');
                }
                break;
              case 'update':
                toolName = 'update';
                if (!params.id) {
                  throw new Error('Quote ID is required for update operation');
                }
                break;
              case 'search':
                toolName = 'search';
                if (!params.searchType && !params.status) {
                  throw new Error('Either searchType with searchTerm, or status is required for search operation');
                }
                break;
              case 'recent':
                toolName = 'recent';
                break;
              case 'addLineItem':
                toolName = 'addLineItem';
                if (!params.quoteId) {
                  throw new Error('Quote ID is required for addLineItem operation');
                }
                if (!params.name) {
                  throw new Error('Line item name is required for addLineItem operation');
                }
                break;
              case 'listLineItems':
                toolName = 'listLineItems';
                if (!params.quoteId) {
                  throw new Error('Quote ID is required for listLineItems operation');
                }
                break;
              case 'updateLineItem':
                toolName = 'updateLineItem';
                if (!params.lineItemId) {
                  throw new Error('Line item ID is required for updateLineItem operation');
                }
                break;
              case 'removeLineItem':
                toolName = 'removeLineItem';
                if (!params.quoteId || !params.lineItemId) {
                  throw new Error('Quote ID and line item ID are required for removeLineItem operation');
                }
                break;
              default:
                throw new Error(`Unknown operation: ${operation}`);
            }
          
            // Find the tool
            const tool = bcp.tools.find(t => t.name === toolName);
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
     * Register Products tools
     */
  };
}
