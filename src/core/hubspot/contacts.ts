/**
 * HubSpot Contacts API
 * Location: src/core/hubspot/contacts.ts
 *
 * Contacts methods of the HubSpot client, supplied as a mixin so they compose
 * onto one façade class without the call sites having to know they were split.
 * See src/core/hubspot-client.ts for how the pieces are assembled.
 */

import { HubspotClientBase, Constructor } from './base.js';
import { FilterOperatorEnum as ContactFilterOperator } from '@hubspot/api-client/lib/codegen/crm/contacts/index.js';
import { AssociationOptions, EnhancedContact, BaseContact } from '../association-enrichment-engine.js';

export function ContactsApi<TBase extends Constructor<HubspotClientBase>>(Base: TBase) {
  return class extends Base {

    /**
     * Create a contact
     * 
     * @param properties - Contact properties
     * @returns Created contact data
     */
    async createContact(properties: Record<string, any>): Promise<any> {
      try {
        const response = await this.client.crm.contacts.basicApi.create({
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
        return this.handleApiError(error, 'createContact');
      }
    }

    /**
     * Get contact by ID with optional association enrichment
     *
     * @param id - Contact ID
     * @param associationOptions - Optional association enrichment configuration
     * @returns Contact data with optional association data
     */
    async getContact(id: string, associationOptions?: AssociationOptions): Promise<EnhancedContact> {
      try {
        const response = await this.client.crm.contacts.basicApi.getById(id);

        const contact: BaseContact = {
          id: response.id,
          properties: response.properties,
          createdAt: typeof response.createdAt === 'string' ? response.createdAt : new Date().toISOString(),
          updatedAt: typeof response.updatedAt === 'string' ? response.updatedAt : new Date().toISOString()
        };

        // Handle association enrichment
        if (associationOptions && associationOptions.associationTypes.length > 0) {
          // Use association enrichment engine for a single contact
          const enrichedResults = await this.associationEngine.enrichContacts([contact], associationOptions);
          return this.formatResponse(enrichedResults[0]);
        }

        return this.formatResponse(contact);
      } catch (error) {
        return this.handleApiError(error, 'getContact');
      }
    }

    /**
     * Update contact properties
     * 
     * @param id - Contact ID
     * @param properties - Properties to update
     * @returns Updated contact data
     */
    async updateContact(id: string, properties: Record<string, any>): Promise<any> {
      try {
        const response = await this.client.crm.contacts.basicApi.update(id, {
          properties
        });
      
        return this.formatResponse({
          id: response.id,
          properties: response.properties,
          createdAt: response.createdAt,
          updatedAt: response.updatedAt
        });
      } catch (error) {
        return this.handleApiError(error, 'updateContact');
      }
    }


    /**
     * Search contacts by email with optional association enrichment
     *
     * @param email - Email to search for
     * @param limit - Maximum number of results
     * @param includeAssociations - Whether to fetch associations (legacy parameter for backward compatibility)
     * @param associationOptions - Optional association enrichment configuration
     * @returns Matching contacts with optional association data
     */
    async searchContactsByEmail(
      email: string,
      limit: number = 10,
      includeAssociations: boolean = false,
      associationOptions?: AssociationOptions
    ): Promise<EnhancedContact[]> {
      try {
        const response = await this.client.crm.contacts.searchApi.doSearch({
          filterGroups: [{
            filters: [{
              propertyName: 'email',
              operator: ContactFilterOperator.Eq,
              value: email
            }]
          }],
          sorts: [],
          after: '0',
          limit,
          properties: ['email', 'firstname', 'lastname', 'company', 'phone']
        });

        let results: BaseContact[] = response.results.map(contact => ({
          id: contact.id,
          properties: contact.properties,
          createdAt: typeof contact.createdAt === 'string' ? contact.createdAt : new Date().toISOString(),
          updatedAt: typeof contact.updatedAt === 'string' ? contact.updatedAt : new Date().toISOString()
        }));

        // Handle association enrichment
        if (associationOptions && associationOptions.associationTypes.length > 0) {
          // Use new association enrichment engine
          const enrichedResults = await this.associationEngine.enrichContacts(results, associationOptions);
          return this.formatResponse(enrichedResults);
        } else if (includeAssociations && results.length > 0) {
          // Legacy company enrichment for backward compatibility
          const legacyEnriched = await this.enrichContactsWithCompanies(results);
          return this.formatResponse(legacyEnriched);
        }

        return this.formatResponse(results);
      } catch (error) {
        return this.handleApiError(error, 'searchContactsByEmail');
      }
    }

    /**
     * Search contacts by name with optional association enrichment
     *
     * @param name - Name to search for
     * @param limit - Maximum number of results
     * @param includeAssociations - Whether to fetch associations (legacy parameter for backward compatibility)
     * @param associationOptions - Optional association enrichment configuration
     * @returns Matching contacts with optional association data
     */
    async searchContactsByName(
      name: string,
      limit: number = 10,
      includeAssociations: boolean = false,
      associationOptions?: AssociationOptions
    ): Promise<EnhancedContact[]> {
      try {
        // Trim and normalize the search input
        const searchTerm = name.trim().toLowerCase();
      
        // Split name into first and last name parts
        const nameParts = searchTerm.split(/\s+/);
        const firstName = nameParts[0];
        const lastName = nameParts.length > 1 ? nameParts.slice(1).join(' ') : '';
      
        // Strategy 1: Try exact match first (if full name provided)
        if (firstName && lastName) {
          // Use a single filter group with multiple filters (AND logic)
          const exactMatchResponse = await this.client.crm.contacts.searchApi.doSearch({
            filterGroups: [{
              filters: [
                {
                  propertyName: 'firstname',
                  operator: ContactFilterOperator.Eq,
                  value: firstName
                },
                {
                  propertyName: 'lastname',
                  operator: ContactFilterOperator.Eq,
                  value: lastName
                }
              ]
            }],
            sorts: [],
            after: '0',
            limit,
            properties: ['email', 'firstname', 'lastname', 'company', 'phone']
          });
        
          // If we found exact matches, return them
          if (exactMatchResponse.results.length > 0) {
            let results: BaseContact[] = exactMatchResponse.results.map(contact => ({
              id: contact.id,
              properties: contact.properties,
              createdAt: typeof contact.createdAt === 'string' ? contact.createdAt : new Date().toISOString(),
              updatedAt: typeof contact.updatedAt === 'string' ? contact.updatedAt : new Date().toISOString()
            }));

            // Handle association enrichment
            if (associationOptions && associationOptions.associationTypes.length > 0) {
              // Use new association enrichment engine
              const enrichedResults = await this.associationEngine.enrichContacts(results, associationOptions);
              return this.formatResponse(enrichedResults);
            } else if (includeAssociations) {
              // Legacy company enrichment for backward compatibility
              const legacyEnriched = await this.enrichContactsWithCompanies(results);
              return this.formatResponse(legacyEnriched);
            }

            return this.formatResponse(results);
          }
        }
      
        // Strategy 2: Use token-based search with AND logic for partial matches
        const filters = [];
      
        if (firstName) {
          filters.push({
            propertyName: 'firstname',
            operator: ContactFilterOperator.ContainsToken,
            value: firstName
          });
        }
      
        if (lastName) {
          filters.push({
            propertyName: 'lastname',
            operator: ContactFilterOperator.ContainsToken,
            value: lastName
          });
        }
      
        // If only one name part, search both first and last name fields
        if (nameParts.length === 1) {
          // Search in both firstname and lastname using OR logic for single name
          const response = await this.client.crm.contacts.searchApi.doSearch({
            filterGroups: [
              {
                filters: [{
                  propertyName: 'firstname',
                  operator: ContactFilterOperator.ContainsToken,
                  value: firstName
                }]
              },
              {
                filters: [{
                  propertyName: 'lastname',
                  operator: ContactFilterOperator.ContainsToken,
                  value: firstName
                }]
              }
            ],
            sorts: [],
            after: '0',
            limit: limit * 2, // Get more results to filter later
            properties: ['email', 'firstname', 'lastname', 'company', 'phone']
          });
        
          // Client-side relevance scoring for single name searches
          const scoredResults = response.results.map(contact => {
            const contactFirstName = (contact.properties.firstname || '').toLowerCase();
            const contactLastName = (contact.properties.lastname || '').toLowerCase();
          
            // Higher score for exact matches
            let score = 0;
            if (contactFirstName === firstName) score += 10;
            else if (contactFirstName.startsWith(firstName)) score += 5;
            else if (contactFirstName.includes(firstName)) score += 2;
          
            if (contactLastName === firstName) score += 10;
            else if (contactLastName.startsWith(firstName)) score += 5;
            else if (contactLastName.includes(firstName)) score += 2;
          
            return { contact, score };
          });
        
          // Sort by score and return top results
          let sortedResults: BaseContact[] = scoredResults
            .sort((a, b) => b.score - a.score)
            .slice(0, limit)
            .map(item => ({
              id: item.contact.id,
              properties: item.contact.properties,
              createdAt: typeof item.contact.createdAt === 'string' ? item.contact.createdAt : new Date().toISOString(),
              updatedAt: typeof item.contact.updatedAt === 'string' ? item.contact.updatedAt : new Date().toISOString()
            }));

          // Handle association enrichment
          if (associationOptions && associationOptions.associationTypes.length > 0) {
            // Use new association enrichment engine
            const enrichedResults = await this.associationEngine.enrichContacts(sortedResults, associationOptions);
            return this.formatResponse(enrichedResults);
          } else if (includeAssociations && sortedResults.length > 0) {
            // Legacy company enrichment for backward compatibility
            const legacyEnriched = await this.enrichContactsWithCompanies(sortedResults);
            return this.formatResponse(legacyEnriched);
          }

          return this.formatResponse(sortedResults);
        }
      
        // For multiple name parts, use AND logic (single filter group)
        const response = await this.client.crm.contacts.searchApi.doSearch({
          filterGroups: [{
            filters
          }],
          sorts: [],
          after: '0',
          limit,
          properties: ['email', 'firstname', 'lastname', 'company', 'phone']
        });
      
        let results: BaseContact[] = response.results.map(contact => ({
          id: contact.id,
          properties: contact.properties,
          createdAt: typeof contact.createdAt === 'string' ? contact.createdAt : new Date().toISOString(),
          updatedAt: typeof contact.updatedAt === 'string' ? contact.updatedAt : new Date().toISOString()
        }));

        // Handle association enrichment
        if (associationOptions && associationOptions.associationTypes.length > 0) {
          // Use new association enrichment engine
          const enrichedResults = await this.associationEngine.enrichContacts(results, associationOptions);
          return this.formatResponse(enrichedResults);
        } else if (includeAssociations && results.length > 0) {
          // Legacy company enrichment for backward compatibility
          const legacyEnriched = await this.enrichContactsWithCompanies(results);
          return this.formatResponse(legacyEnriched);
        }

        return this.formatResponse(results);
      } catch (error) {
        return this.handleApiError(error, 'searchContactsByName');
      }
    }
  
    /**
     * Enrich contacts with their associated company data
     * 
     * @param contacts - Array of contacts to enrich
     * @returns Contacts with company associations
     */
    private async enrichContactsWithCompanies(contacts: any[]): Promise<any[]> {
      try {
        // Fetch each contact with associations
        const enrichedContacts = await Promise.all(
          contacts.map(async (contact) => {
            try {
              // Get the contact with associations
              const contactWithAssoc = await this.client.crm.contacts.basicApi.getById(
                contact.id,
                undefined,  // properties
                undefined,  // propertiesWithHistory
                ['companies'],  // associations
                false  // archived
              );
            
              // If there are associated companies, get the primary one
              if (contactWithAssoc.associations?.companies?.results && 
                  contactWithAssoc.associations.companies.results.length > 0) {
                const primaryCompanyId = contactWithAssoc.associations.companies.results[0].id;
              
                try {
                  // Fetch the company details
                  const company = await this.client.crm.companies.basicApi.getById(primaryCompanyId);
                
                  // Add company info to the contact properties
                  contact.properties.associatedCompanyId = primaryCompanyId;
                  contact.properties.associatedCompanyName = company.properties.name || '';
                  contact.associations = contactWithAssoc.associations;
                } catch (companyError) {
                  // If we can't fetch the company, at least include the ID
                  contact.properties.associatedCompanyId = primaryCompanyId;
                  contact.associations = contactWithAssoc.associations;
                }
              }
            } catch (assocError) {
              // If we can't fetch associations, return the contact as-is
              console.error(`Failed to fetch associations for contact ${contact.id}:`, assocError);
            }
          
            return contact;
          })
        );
      
        return enrichedContacts;
      } catch (error) {
        // If enrichment fails, return the original contacts
        console.error('Failed to enrich contacts with companies:', error);
        return contacts;
      }
    }

    /**
     * Get recent contacts with optional association enrichment
     *
     * @param limit - Maximum number of results
     * @param associationOptions - Optional association enrichment configuration
     * @returns Recent contacts with optional association data
     */
    async getRecentContacts(limit: number = 10, associationOptions?: AssociationOptions): Promise<EnhancedContact[]> {
      try {
        // Use search API instead of getPage to get better control over properties
        const response = await this.client.crm.contacts.searchApi.doSearch({
          filterGroups: [],
          sorts: [
            {
              propertyName: 'createdate',
              direction: 'DESCENDING'
            } as any
          ],
          after: '0',
          limit,
          properties: ['email', 'firstname', 'lastname']
        });

        let results: BaseContact[] = response.results.map(contact => ({
          id: contact.id,
          properties: contact.properties,
          createdAt: typeof contact.createdAt === 'string' ? contact.createdAt : new Date().toISOString(),
          updatedAt: typeof contact.updatedAt === 'string' ? contact.updatedAt : new Date().toISOString()
        }));

        // Handle association enrichment
        if (associationOptions && associationOptions.associationTypes.length > 0) {
          // Use new association enrichment engine
          const enrichedResults = await this.associationEngine.enrichContacts(results, associationOptions);
          return this.formatResponse(enrichedResults);
        }

        return this.formatResponse(results);
      } catch (error) {
        return this.handleApiError(error, 'getRecentContacts');
      }
    }
  };
}
