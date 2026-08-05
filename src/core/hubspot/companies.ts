/**
 * HubSpot Companies API
 * Location: src/core/hubspot/companies.ts
 *
 * Companies methods of the HubSpot client, supplied as a mixin so they compose
 * onto one façade class without the call sites having to know they were split.
 * See src/core/hubspot-client.ts for how the pieces are assembled.
 */

import { HubspotClientBase, Constructor } from './base.js';
import { FilterOperatorEnum as CompanyFilterOperator } from '@hubspot/api-client/lib/codegen/crm/companies/index.js';

export function CompaniesApi<TBase extends Constructor<HubspotClientBase>>(Base: TBase) {
  return class extends Base {

    /**
     * Create a company
     * 
     * @param properties - Company properties
     * @returns Created company data
     */
    async createCompany(properties: Record<string, any>): Promise<any> {
      try {
        const response = await this.client.crm.companies.basicApi.create({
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
        return this.handleApiError(error, 'createCompany');
      }
    }

    /**
     * Get company by ID
     * 
     * @param id - Company ID
     * @returns Company data
     */
    async getCompany(id: string): Promise<any> {
      try {
        const response = await this.client.crm.companies.basicApi.getById(id);
      
        return this.formatResponse({
          id: response.id,
          properties: response.properties,
          createdAt: response.createdAt,
          updatedAt: response.updatedAt
        });
      } catch (error) {
        return this.handleApiError(error, 'getCompany');
      }
    }

    /**
     * Update company properties
     * 
     * @param id - Company ID
     * @param properties - Properties to update
     * @returns Updated company data
     */
    async updateCompany(id: string, properties: Record<string, any>): Promise<any> {
      try {
        const response = await this.client.crm.companies.basicApi.update(id, {
          properties
        });
      
        return this.formatResponse({
          id: response.id,
          properties: response.properties,
          createdAt: response.createdAt,
          updatedAt: response.updatedAt
        });
      } catch (error) {
        return this.handleApiError(error, 'updateCompany');
      }
    }


    /**
     * Search companies by domain
     * 
     * @param domain - Domain to search for
     * @param limit - Maximum number of results
     * @returns Matching companies
     */
    async searchCompaniesByDomain(domain: string, limit: number = 10): Promise<any[]> {
      try {
        const response = await this.client.crm.companies.searchApi.doSearch({
          filterGroups: [{
            filters: [{
              propertyName: 'domain',
              operator: CompanyFilterOperator.Eq,
              value: domain
            }]
          }],
          sorts: [],
          after: '0',
          limit,
          properties: ['name', 'domain', 'website', 'industry', 'description']
        });
      
        return this.formatResponse(response.results.map(company => ({
          id: company.id,
          properties: company.properties,
          createdAt: company.createdAt,
          updatedAt: company.updatedAt
        })));
      } catch (error) {
        return this.handleApiError(error, 'searchCompaniesByDomain');
      }
    }

    /**
     * Search companies by name
     * 
     * @param name - Name to search for
     * @param limit - Maximum number of results
     * @returns Matching companies
     */
    async searchCompaniesByName(name: string, limit: number = 10): Promise<any[]> {
      try {
        const response = await this.client.crm.companies.searchApi.doSearch({
          filterGroups: [{
            filters: [{
              propertyName: 'name',
              operator: CompanyFilterOperator.ContainsToken,
              value: name
            }]
          }],
          sorts: [],
          after: '0',
          limit,
          properties: ['name', 'domain', 'website', 'industry', 'description']
        });
      
        return this.formatResponse(response.results.map(company => ({
          id: company.id,
          properties: company.properties,
          createdAt: company.createdAt,
          updatedAt: company.updatedAt
        })));
      } catch (error) {
        return this.handleApiError(error, 'searchCompaniesByName');
      }
    }

    /**
     * Get recent companies
     * 
     * @param limit - Maximum number of results
     * @returns Recent companies
     */
    async getRecentCompanies(limit: number = 10): Promise<any[]> {
      try {
        // Use search API instead of getPage to get better control over properties
        const response = await this.client.crm.companies.searchApi.doSearch({
          filterGroups: [],
          sorts: [
            {
              propertyName: 'createdate',
              direction: 'DESCENDING'
            } as any
          ],
          after: '0',
          limit,
          properties: ['name', 'domain', 'website']
        });
      
        return this.formatResponse(response.results.map(company => ({
          id: company.id,
          properties: company.properties,
          createdAt: company.createdAt,
          updatedAt: company.updatedAt
        })));
      } catch (error) {
        return this.handleApiError(error, 'getRecentCompanies');
      }
    }
  };
}
