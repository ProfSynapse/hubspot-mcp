/**
 * HubSpot Email activities API
 * Location: src/core/hubspot/emails.ts
 *
 * Email activities methods of the HubSpot client, supplied as a mixin so they compose
 * onto one façade class without the call sites having to know they were split.
 * See src/core/hubspot-client.ts for how the pieces are assembled.
 */

import { HubspotClientBase, Constructor } from './base.js';
import { FilterOperatorEnum as ObjectFilterOperator } from '@hubspot/api-client/lib/codegen/crm/objects/index.js';

export function EmailsApi<TBase extends Constructor<HubspotClientBase>>(Base: TBase) {
  return class extends Base {

    /**
     * Create an email activity/engagement
     * 
     * @param properties - Email properties
     * @returns Created email data
     */
    async createEmail(properties: Record<string, any>): Promise<any> {
      try {
        const response = await this.client.crm.objects.basicApi.create('emails', {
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
        return this.handleApiError(error, 'createEmail');
      }
    }

    /**
     * Get email by ID
     * 
     * @param id - Email ID
     * @returns Email data
     */
    async getEmail(id: string): Promise<any> {
      try {
        const response = await this.client.crm.objects.basicApi.getById('emails', id);
      
        return this.formatResponse({
          id: response.id,
          properties: response.properties,
          createdAt: response.createdAt,
          updatedAt: response.updatedAt
        });
      } catch (error) {
        return this.handleApiError(error, 'getEmail');
      }
    }

    /**
     * Search emails
     * 
     * @param searchQuery - Search query
     * @param limit - Maximum number of results
     * @returns Matching emails
     */
    async searchEmails(searchQuery: string, limit: number = 10): Promise<any[]> {
      try {
        const response = await this.client.crm.objects.searchApi.doSearch('emails', {
          filterGroups: [{
            filters: [{
              propertyName: 'hs_email_subject',
              operator: ObjectFilterOperator.ContainsToken,
              value: searchQuery
            }]
          }],
          sorts: [],
          after: '0',
          limit,
          properties: ['hs_email_subject', 'hs_email_text', 'hs_timestamp']
        });
      
        return this.formatResponse(response.results.map(email => ({
          id: email.id,
          properties: email.properties,
          createdAt: email.createdAt,
          updatedAt: email.updatedAt
        })));
      } catch (error) {
        return this.handleApiError(error, 'searchEmails');
      }
    }
  };
}
