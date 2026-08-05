/**
 * HubSpot Quotes API
 * Location: src/core/hubspot/quotes.ts
 *
 * Quotes methods of the HubSpot client, supplied as a mixin so they compose
 * onto one façade class without the call sites having to know they were split.
 * See src/core/hubspot-client.ts for how the pieces are assembled.
 */

import { HubspotClientBase, Constructor } from './base.js';
import { FilterOperatorEnum as QuoteFilterOperator } from '@hubspot/api-client/lib/codegen/crm/quotes/index.js';

export function QuotesApi<TBase extends Constructor<HubspotClientBase>>(Base: TBase) {
  return class extends Base {

    /**
     * Create a quote
     * 
     * @param properties - Quote properties
     * @returns Created quote data
     */
    async createQuote(properties: Record<string, any>): Promise<any> {
      try {
        const response = await this.client.crm.quotes.basicApi.create({
          properties,
          associations: []
        });
      
        return this.formatResponse({
          id: response.id,
          properties: response.properties,
          createdAt: response.createdAt,
          updatedAt: response.updatedAt
        });
      } catch (error) {
        return this.handleApiError(error, 'createQuote');
      }
    }

    /**
     * Get quote by ID
     * 
     * @param id - Quote ID
     * @returns Quote data
     */
    async getQuote(id: string): Promise<any> {
      try {
        const response = await this.client.crm.quotes.basicApi.getById(id);
      
        return this.formatResponse({
          id: response.id,
          properties: response.properties,
          createdAt: response.createdAt,
          updatedAt: response.updatedAt
        });
      } catch (error) {
        return this.handleApiError(error, 'getQuote');
      }
    }

    /**
     * Update quote properties
     * 
     * @param id - Quote ID
     * @param properties - Properties to update
     * @returns Updated quote data
     */
    async updateQuote(id: string, properties: Record<string, any>): Promise<any> {
      try {
        const response = await this.client.crm.quotes.basicApi.update(id, {
          properties
        });
      
        return this.formatResponse({
          id: response.id,
          properties: response.properties,
          createdAt: response.createdAt,
          updatedAt: response.updatedAt
        });
      } catch (error) {
        return this.handleApiError(error, 'updateQuote');
      }
    }


    /**
     * Search quotes
     * 
     * @param searchQuery - Search query
     * @param limit - Maximum number of results
     * @returns Matching quotes
     */
    async searchQuotes(searchQuery: string, limit: number = 10): Promise<any[]> {
      try {
        const response = await this.client.crm.quotes.searchApi.doSearch({
          filterGroups: [{
            filters: [{
              propertyName: 'hs_title',
              operator: QuoteFilterOperator.ContainsToken,
              value: searchQuery
            }]
          }],
          sorts: [],
          after: '0',
          limit,
          properties: ['hs_title', 'hs_expiration_date', 'hs_domain']
        });
      
        return this.formatResponse(response.results.map(quote => ({
          id: quote.id,
          properties: quote.properties,
          createdAt: quote.createdAt,
          updatedAt: quote.updatedAt
        })));
      } catch (error) {
        return this.handleApiError(error, 'searchQuotes');
      }
    }
  };
}
