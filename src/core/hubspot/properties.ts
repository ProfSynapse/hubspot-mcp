/**
 * HubSpot Properties API
 * Location: src/core/hubspot/properties.ts
 *
 * Properties methods of the HubSpot client, supplied as a mixin so they compose
 * onto one façade class without the call sites having to know they were split.
 * See src/core/hubspot-client.ts for how the pieces are assembled.
 */

import { HubspotClientBase, Constructor } from './base.js';

export function PropertiesApi<TBase extends Constructor<HubspotClientBase>>(Base: TBase) {
  return class extends Base {

    /**
     * Create a custom property
     * 
     * @param objectType - Object type
     * @param propertyData - Property data
     * @returns Created property data
     */
    async createProperty(objectType: string, propertyData: Record<string, any>): Promise<any> {
      try {
        const response = await this.client.crm.properties.coreApi.create(objectType, propertyData as any);
        return this.formatResponse(response);
      } catch (error) {
        return this.handleApiError(error, 'createProperty');
      }
    }

    /**
     * Get property by name
     * 
     * @param objectType - Object type
     * @param propertyName - Property name
     * @returns Property data
     */
    async getProperty(objectType: string, propertyName: string): Promise<any> {
      try {
        const response = await this.client.crm.properties.coreApi.getByName(objectType, propertyName);
        return this.formatResponse(response);
      } catch (error) {
        return this.handleApiError(error, 'getProperty');
      }
    }

    /**
     * Update property
     * 
     * @param objectType - Object type
     * @param propertyName - Property name
     * @param propertyData - Updated property data
     * @returns Updated property data
     */
    async updateProperty(objectType: string, propertyName: string, propertyData: Record<string, any>): Promise<any> {
      try {
        const response = await this.client.crm.properties.coreApi.update(objectType, propertyName, propertyData);
        return this.formatResponse(response);
      } catch (error) {
        return this.handleApiError(error, 'updateProperty');
      }
    }


    /**
     * List properties for an object type
     * 
     * @param objectType - Object type
     * @returns List of properties
     */
    async listProperties(objectType: string): Promise<any[]> {
      try {
        const response = await this.client.crm.properties.coreApi.getAll(objectType);
        return this.formatResponse(response.results);
      } catch (error) {
        return this.handleApiError(error, 'listProperties');
      }
    }
  };
}
