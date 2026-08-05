/**
 * HubSpot Products API
 * Location: src/core/hubspot/products.ts
 *
 * Products methods of the HubSpot client, supplied as a mixin so they compose
 * onto one façade class without the call sites having to know they were split.
 * See src/core/hubspot-client.ts for how the pieces are assembled.
 */

import { HubspotClientBase, Constructor } from './base.js';
import { FilterOperatorEnum as ProductFilterOperator } from '@hubspot/api-client/lib/codegen/crm/products/index.js';

export function ProductsApi<TBase extends Constructor<HubspotClientBase>>(Base: TBase) {
  return class extends Base {

    /**
     * Create a product
     * 
     * @param properties - Product properties
     * @returns Created product data
     */
    async createProduct(properties: Record<string, any>): Promise<any> {
      try {
        const response = await this.client.crm.products.basicApi.create({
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
        return this.handleApiError(error, 'createProduct');
      }
    }

    /**
     * Get product by ID
     * 
     * @param id - Product ID
     * @returns Product data
     */
    async getProduct(id: string): Promise<any> {
      try {
        const response = await this.client.crm.products.basicApi.getById(id);
      
        return this.formatResponse({
          id: response.id,
          properties: response.properties,
          createdAt: response.createdAt,
          updatedAt: response.updatedAt
        });
      } catch (error) {
        return this.handleApiError(error, 'getProduct');
      }
    }

    /**
     * Update product properties
     * 
     * @param id - Product ID
     * @param properties - Properties to update
     * @returns Updated product data
     */
    async updateProduct(id: string, properties: Record<string, any>): Promise<any> {
      try {
        const response = await this.client.crm.products.basicApi.update(id, {
          properties
        });
      
        return this.formatResponse({
          id: response.id,
          properties: response.properties,
          createdAt: response.createdAt,
          updatedAt: response.updatedAt
        });
      } catch (error) {
        return this.handleApiError(error, 'updateProduct');
      }
    }


    /**
     * Search products
     * 
     * @param searchQuery - Search query
     * @param limit - Maximum number of results
     * @returns Matching products
     */
    async searchProducts(searchQuery: string, limit: number = 10): Promise<any[]> {
      try {
        const response = await this.client.crm.products.searchApi.doSearch({
          filterGroups: [{
            filters: [{
              propertyName: 'name',
              operator: ProductFilterOperator.ContainsToken,
              value: searchQuery
            }]
          }],
          sorts: [],
          after: '0',
          limit,
          properties: ['name', 'price', 'description']
        });
      
        return this.formatResponse(response.results.map(product => ({
          id: product.id,
          properties: product.properties,
          createdAt: product.createdAt,
          updatedAt: product.updatedAt
        })));
      } catch (error) {
        return this.handleApiError(error, 'searchProducts');
      }
    }

    /**
     * Get recent products
     * 
     * @param limit - Maximum number of results
     * @returns Recent products
     */
    async getRecentProducts(limit: number = 10): Promise<any[]> {
      try {
        // Use search API instead of getPage to get better control over properties
        const response = await this.client.crm.products.searchApi.doSearch({
          filterGroups: [],
          sorts: [
            {
              propertyName: 'createdate',
              direction: 'DESCENDING'
            } as any
          ],
          after: '0',
          limit,
          properties: ['name', 'price', 'description']
        });
      
        return this.formatResponse(response.results.map(product => ({
          id: product.id,
          properties: product.properties,
          createdAt: product.createdAt,
          updatedAt: product.updatedAt
        })));
      } catch (error) {
        return this.handleApiError(error, 'getRecentProducts');
      }
    }
  };
}
