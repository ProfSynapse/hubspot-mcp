/**
 * HubSpot Deals API
 * Location: src/core/hubspot/deals.ts
 *
 * Deals methods of the HubSpot client, supplied as a mixin so they compose
 * onto one façade class without the call sites having to know they were split.
 * See src/core/hubspot-client.ts for how the pieces are assembled.
 */

import { HubspotClientBase, Constructor } from './base.js';

export function DealsApi<TBase extends Constructor<HubspotClientBase>>(Base: TBase) {
  return class extends Base {

    /**
     * Create a deal
     * 
     * @param properties - Deal properties
     * @returns Created deal data
     */
    async createDeal(properties: Record<string, any>): Promise<any> {
      try {
        const response = await this.client.crm.deals.basicApi.create({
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
        return this.handleApiError(error, 'createDeal');
      }
    }

    /**
     * Get deal by ID
     * 
     * @param id - Deal ID
     * @returns Deal data
     */
    async getDeal(id: string): Promise<any> {
      try {
        const response = await this.client.crm.deals.basicApi.getById(id);
      
        return this.formatResponse({
          id: response.id,
          properties: response.properties,
          createdAt: response.createdAt,
          updatedAt: response.updatedAt
        });
      } catch (error) {
        return this.handleApiError(error, 'getDeal');
      }
    }

    /**
     * Update deal properties
     * 
     * @param id - Deal ID
     * @param properties - Properties to update
     * @returns Updated deal data
     */
    async updateDeal(id: string, properties: Record<string, any>): Promise<any> {
      try {
        const response = await this.client.crm.deals.basicApi.update(id, {
          properties
        });
      
        return this.formatResponse({
          id: response.id,
          properties: response.properties,
          createdAt: response.createdAt,
          updatedAt: response.updatedAt
        });
      } catch (error) {
        return this.handleApiError(error, 'updateDeal');
      }
    }


    /**
     * Search deals
     * 
     * @param searchRequest - Search request
     * @returns Matching deals
     */
    async searchDeals(searchRequest: any): Promise<any[]> {
      try {
        const response = await this.client.crm.deals.searchApi.doSearch(searchRequest);
      
        return this.formatResponse(response.results.map(deal => ({
          id: deal.id,
          properties: deal.properties,
          createdAt: deal.createdAt,
          updatedAt: deal.updatedAt
        })));
      } catch (error) {
        return this.handleApiError(error, 'searchDeals');
      }
    }

    /**
     * Search deals by name
     * 
     * @param name - Name to search for
     * @param limit - Maximum number of results
     * @returns Matching deals
     */
    async searchDealsByName(name: string, limit: number = 10): Promise<any[]> {
      try {
        const searchRequest = {
          filterGroups: [{
            filters: [{
              propertyName: 'dealname',
              operator: 'CONTAINS_TOKEN',
              value: name
            }]
          }],
          sorts: [],
          after: '0',
          limit,
          properties: ['dealname', 'amount', 'closedate', 'dealstage', 'pipeline', 'description']
        };

        return await this.searchDeals(searchRequest);
      } catch (error) {
        return this.handleApiError(error, 'searchDealsByName');
      }
    }

    /**
     * Search deals by modified date
     * 
     * @param date - Modified date
     * @param limit - Maximum number of results
     * @returns Matching deals
     */
    async searchDealsByModifiedDate(date: Date, limit: number = 100): Promise<any[]> {
      try {
        const searchRequest = {
          filterGroups: [{
            filters: [{
              propertyName: 'hs_lastmodifieddate',
              operator: 'GTE',
              value: date.getTime().toString()
            }]
          }],
          sorts: [],
          after: '0',
          limit,
          properties: ['dealname', 'amount', 'closedate', 'dealstage', 'pipeline', 'description']
        };

        return await this.searchDeals(searchRequest);
      } catch (error) {
        return this.handleApiError(error, 'searchDealsByModifiedDate');
      }
    }

    /**
     * Get recent deals
     * 
     * @param limit - Maximum number of results
     * @returns Recent deals
     */
    async getRecentDeals(limit: number = 10): Promise<any[]> {
      try {
        // Use search API instead of getPage to get better control over properties
        const response = await this.client.crm.deals.searchApi.doSearch({
          filterGroups: [],
          sorts: [
            {
              propertyName: 'createdate',
              direction: 'DESCENDING'
            } as any
          ],
          after: '0',
          limit,
          properties: ['dealname', 'amount', 'closedate', 'dealstage']
        });
      
        return this.formatResponse(response.results.map(deal => ({
          id: deal.id,
          properties: deal.properties,
          createdAt: deal.createdAt,
          updatedAt: deal.updatedAt
        })));
      } catch (error) {
        return this.handleApiError(error, 'getRecentDeals');
      }
    }
  };
}
