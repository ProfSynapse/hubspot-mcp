/**
 * HubSpot Associations API
 * Location: src/core/hubspot/associations.ts
 *
 * Associations methods of the HubSpot client, supplied as a mixin so they compose
 * onto one façade class without the call sites having to know they were split.
 * See src/core/hubspot-client.ts for how the pieces are assembled.
 */

import { HubspotClientBase, Constructor } from './base.js';
import { objectAssociationsPath } from '../api-version.js';

export function AssociationsApi<TBase extends Constructor<HubspotClientBase>>(Base: TBase) {
  return class extends Base {

    /**
     * Create an association between two objects
     * 
     * @param fromObjectType - Source object type
     * @param fromObjectId - Source object ID
     * @param toObjectType - Target object type
     * @param toObjectId - Target object ID
     * @param associationTypeId - Association type ID
     */
    async createAssociation(
      fromObjectType: string,
      fromObjectId: string,
      toObjectType: string,
      toObjectId: string,
      associationTypeId: number = 1
    ): Promise<void> {
      try {
        await this.client.apiRequest({
          method: 'PUT',
          path: objectAssociationsPath(fromObjectType, fromObjectId, `/${toObjectType}/${toObjectId}`),
          body: [{
            associationCategory: 'HUBSPOT_DEFINED',
            associationTypeId
          }]
        });
      } catch (error) {
        this.handleApiError(error, 'createAssociation');
      }
    }


    /**
     * List associations for an object
     * 
     * @param objectType - Object type
     * @param objectId - Object ID
     * @param toObjectType - Target object type
     * @param limit - Maximum number of results
     * @returns List of associations
     */
    async listAssociations(
      objectType: string,
      objectId: string,
      toObjectType: string,
      limit: number = 100
    ): Promise<any> {
      try {
        const response = await this.client.apiRequest({
          method: 'GET',
          path: objectAssociationsPath(objectType, objectId, `/${toObjectType}?limit=${limit}`)
        });
      
        // apiRequest resolves to a fetch Response; the body must be parsed before use.
        return this.formatResponse(await response.json());
      } catch (error) {
        return this.handleApiError(error, 'listAssociations');
      }
    }
  };
}
