/**
 * Custom Objects Shared Tool Helpers
 * Location: src/bcps/CustomObjects/customObjects.shared.ts
 *
 * Service construction and error handling shared by every CustomObjects tool.
 *
 * Used by:
 * - src/bcps/CustomObjects/schemas.*.ts
 * - src/bcps/CustomObjects/records.*.ts
 */

import { BcpError, ServiceConfig } from '../../core/types.js';
import { CustomObjectsService } from './customObjects.service.js';

/**
 * Builds and initializes a CustomObjectsService from the ambient access token.
 *
 * @throws BcpError when HUBSPOT_ACCESS_TOKEN is absent.
 */
export async function getCustomObjectsService(): Promise<CustomObjectsService> {
  const config: ServiceConfig = {
    hubspotAccessToken: process.env.HUBSPOT_ACCESS_TOKEN || ''
  };

  if (!config.hubspotAccessToken) {
    throw new BcpError(
      'HubSpot access token is missing. Please ensure HUBSPOT_ACCESS_TOKEN is set.',
      'AUTH_ERROR',
      401
    );
  }

  const service = new CustomObjectsService(config);
  await service.init();
  return service;
}

/**
 * Rethrows a tool failure as a BcpError, preserving an existing one untouched.
 *
 * Custom object work fails in two characteristic ways that the raw API message
 * does not explain, so both get a targeted hint:
 *  - a missing `crm.schemas.custom.*` / `crm.objects.custom.*` scope on the token
 *  - an objectTypeId that does not exist in this portal
 */
export function rethrowToolError(error: unknown, context: string): never {
  if (error instanceof BcpError) {
    throw error;
  }

  const message = error instanceof Error ? error.message : String(error);
  const status = (error as any)?.status || 500;

  if (status === 403 || /scope/i.test(message)) {
    throw new BcpError(
      `${context}: ${message}. This usually means the private app token is missing a custom ` +
        `object scope. Schema operations need crm.schemas.custom.read / crm.schemas.custom.write; ` +
        `record operations need crm.objects.custom.read / crm.objects.custom.write.`,
      'AUTH_ERROR',
      403
    );
  }

  throw new BcpError(`${context}: ${message}`, 'API_ERROR', status);
}
