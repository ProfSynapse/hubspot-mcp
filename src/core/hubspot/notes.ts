/**
 * HubSpot Notes API
 * Location: src/core/hubspot/notes.ts
 *
 * Notes methods of the HubSpot client, supplied as a mixin so they compose
 * onto one façade class without the call sites having to know they were split.
 * See src/core/hubspot-client.ts for how the pieces are assembled.
 */

import { HubspotClientBase, Constructor } from './base.js';

export function NotesApi<TBase extends Constructor<HubspotClientBase>>(Base: TBase) {
  return class extends Base {

    /**
     * Create a note
     * 
     * @param properties - Note properties
     * @returns Created note data
     */
    async createNote(properties: Record<string, any>): Promise<any> {
      try {
        const response = await this.client.crm.objects.basicApi.create('notes', {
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
        return this.handleApiError(error, 'createNote');
      }
    }

    /**
     * Get note by ID
     * 
     * @param id - Note ID
     * @returns Note data
     */
    async getNote(id: string): Promise<any> {
      try {
        const response = await this.client.crm.objects.basicApi.getById('notes', id);
      
        return this.formatResponse({
          id: response.id,
          properties: response.properties,
          createdAt: response.createdAt,
          updatedAt: response.updatedAt
        });
      } catch (error) {
        return this.handleApiError(error, 'getNote');
      }
    }

    /**
     * Update note properties
     * 
     * @param id - Note ID
     * @param properties - Properties to update
     * @returns Updated note data
     */
    async updateNote(id: string, properties: Record<string, any>): Promise<any> {
      try {
        const response = await this.client.crm.objects.basicApi.update('notes', id, {
          properties
        });
      
        return this.formatResponse({
          id: response.id,
          properties: response.properties,
          createdAt: response.createdAt,
          updatedAt: response.updatedAt
        });
      } catch (error) {
        return this.handleApiError(error, 'updateNote');
      }
    }


    /**
     * Search notes
     * 
     * @param searchRequest - Search request
     * @returns Matching notes
     */
    async searchNotes(searchRequest: any): Promise<any[]> {
      try {
        const response = await this.client.crm.objects.searchApi.doSearch('notes', searchRequest);
      
        return this.formatResponse(response.results.map(note => ({
          id: note.id,
          properties: note.properties,
          createdAt: note.createdAt,
          updatedAt: note.updatedAt
        })));
      } catch (error) {
        return this.handleApiError(error, 'searchNotes');
      }
    }
  };
}
