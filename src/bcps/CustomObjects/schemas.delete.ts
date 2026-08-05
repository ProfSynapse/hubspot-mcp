/**
 * Delete Object Schema Tool
 *
 * Removes a custom object type from the portal.
 * Part of the CustomObjects BCP.
 *
 * ## Guardrail
 *
 * Deleting a schema is portal-wide and affects every user of the account, so
 * this tool will not act on an objectTypeId alone. The handler first reads the
 * schema and requires the caller to echo back its internal name in
 * `confirmName`. That makes a delete impossible without having looked at what
 * is about to be destroyed, and turns a hallucinated or stale ID into a safe
 * validation error instead of data loss.
 */

import { ToolDefinition, InputSchema, BcpError } from '../../core/types.js';
import { enhanceResponse } from '../../core/response-enhancer.js';
import { getCustomObjectsService, rethrowToolError } from './customObjects.shared.js';

const inputSchema: InputSchema = {
  type: 'object',
  properties: {
    objectType: {
      type: 'string',
      description: 'The objectTypeId (e.g. "2-12345") or fullyQualifiedName of the object type to delete.'
    },
    confirmName: {
      type: 'string',
      description:
        'The object type\'s internal name (the "name" field from getSchema), echoed back as confirmation. The delete is refused if it does not match.'
    },
    confirm: {
      type: 'boolean',
      description: 'Must be explicitly true. Acknowledges that this removes the object type portal-wide.'
    },
    hardDelete: {
      type: 'boolean',
      description:
        'When true, the type is archived and then purged, permanently removing it and freeing its name for reuse. When false or omitted, the type is only archived and can be restored. Defaults to false.'
    }
  },
  required: ['objectType', 'confirmName', 'confirm']
};

export const tool: ToolDefinition = {
  name: 'deleteSchema',
  description:
    'Delete a custom object type. DESTRUCTIVE and portal-wide. Requires confirm:true plus confirmName matching the schema\'s internal name. HubSpot refuses the delete while any records, associations or custom properties still exist on the type.',
  inputSchema,
  handler: async params => {
    try {
      if (params.confirm !== true) {
        throw new BcpError(
          'Refusing to delete: confirm must be explicitly true. This removes the object type for every user in the portal.',
          'VALIDATION_ERROR',
          400
        );
      }

      const service = await getCustomObjectsService();

      // Read first, so the confirmation is checked against reality rather than
      // against whatever the caller believes is at this ID.
      const schema = await service.getSchema(params.objectType);

      if (params.confirmName !== schema.name) {
        throw new BcpError(
          `Refusing to delete: confirmName "${params.confirmName}" does not match the object type at ` +
            `'${params.objectType}', whose name is "${schema.name}" ` +
            `(${schema.labels?.singular || schema.name}). Verify you are deleting the intended type.`,
          'VALIDATION_ERROR',
          400
        );
      }

      const hardDelete = params.hardDelete === true;
      await service.deleteSchema(params.objectType, hardDelete);

      const response = {
        success: true,
        data: {
          objectTypeId: schema.objectTypeId,
          name: schema.name,
          hardDelete
        },
        message: hardDelete
          ? `Permanently deleted object type "${schema.name}" (${schema.objectTypeId}). Its name is now free for reuse.`
          : `Deleted object type "${schema.name}" (${schema.objectTypeId}). It is archived and can be restored by HubSpot support.`
      };

      return enhanceResponse(response, 'deleteSchema', params, 'CustomObjects');
    } catch (error) {
      rethrowToolError(error, `Failed to delete object schema '${params.objectType}'`);
    }
  }
};
