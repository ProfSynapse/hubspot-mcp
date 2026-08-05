/**
 * HubSpot Client Base
 * Location: src/core/hubspot/base.ts
 *
 * The state and error handling every domain mixin builds on: the SDK client,
 * the association engine, and the single `handleApiError` that maps HubSpot's
 * failures onto ApiError. Splitting the client by domain only works because
 * these live in exactly one place — see src/core/hubspot-client.ts.
 */

import { Client } from '@hubspot/api-client';
import { ApiError, ApiErrorType } from '../types.js';
import { AssociationEnrichmentEngine } from '../association-enrichment-engine.js';

/** Constructor shape a mixin can extend. Required by the TypeScript mixin pattern. */
export type Constructor<T = {}> = new (...args: any[]) => T;

export class HubspotClientBase {
  protected client: Client;
  protected currentOperation: string = '';
  protected associationEngine: AssociationEnrichmentEngine;

  /**
   * @param apiKey - HubSpot API key. Empty is tolerated so a DXT extension can
   *   start before the user has supplied one through the settings UI.
   */
  constructor(apiKey: string) {
    this.client = new Client({
      accessToken: apiKey || 'placeholder'
    });

    this.associationEngine = new AssociationEnrichmentEngine(this.client);
  }


  /**
   * Get the access token from environment variables
   * 
   * @returns Access token
   */
  protected getAccessToken(): string {
    const token = process.env.HUBSPOT_ACCESS_TOKEN;
    if (!token) {
      throw new Error('Access token not available');
    }
    return token;
  }

  /**
   * Test connection to HubSpot API
   * 
   * @returns Promise that resolves if connection is successful
   */
  async testConnection(): Promise<void> {
    try {
      // Use a lightweight API call to test connectivity
      await this.client.crm.companies.basicApi.getPage(1, undefined, undefined, undefined, undefined, false);
    } catch (error) {
      this.handleApiError(error, 'testConnection');
    }
  }

  /**
   * Handle API errors consistently
   */
  protected handleApiError(error: unknown, operation: string): never {
    this.currentOperation = operation;
    
    // Network errors
    if (error instanceof TypeError && error.message.includes('fetch')) {
      throw new ApiError(
        `Network error: ${error.message}`,
        undefined,
        operation,
        'network_error'
      );
    }

    // Re-throw ApiErrors
    if (error instanceof ApiError) {
      throw error;
    }

    // Parse HubSpot error messages
    const message = error instanceof Error ? error.message : String(error);
    let errorType: ApiErrorType = 'unknown';
    let status = 500;
    
    if (message.includes('unauthorized') || message.includes('forbidden') || message.includes('access token')) {
      errorType = 'auth_error';
      status = 401;
    } else if (message.includes('not found')) {
      status = 404;
    } else if (message.includes('rate limit')) {
      errorType = 'rate_limit';
      status = 429;
    } else if (message.includes('validation') || message.includes('invalid')) {
      errorType = 'validation_error';
      status = 400;
    }

    throw new ApiError(
      `HubSpot API error: ${message}`,
      status,
      operation,
      errorType
    );
  }

  /**
   * Format response data consistently
   */
  protected formatResponse<T>(data: T): T {
    return data;
  }
}
