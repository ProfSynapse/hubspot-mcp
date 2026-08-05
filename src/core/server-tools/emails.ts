/**
 * Emails Tool Registration (stdio server)
 * Location: src/core/server-tools/emails.ts
 *
 * Registers the emails tools on the stdio/DXT MCP server, supplied as a
 * mixin so it composes onto HubspotBCPServer without the registrar bodies
 * changing. See src/core/server.ts for how the pieces are assembled.
 */

import { z } from 'zod';
import { HubspotServerBase, Constructor } from './base.js';
import { ToolDefinition, validateParams } from '../types.js';
import { emailTools } from '../../bcps/Emails/index.js';

export function EmailsTools<TBase extends Constructor<HubspotServerBase>>(Base: TBase) {
  return class extends Base {
    registerEmailsTools(): void {
      // Define a combined schema for all email operations
      const emailOperationEnum = z.enum(['create', 'get', 'update', 'list', 'recent']);
    
      // Consolidate all properties from individual email tools' inputSchemas
      const allEmailParams = {
        operation: emailOperationEnum.describe('Operation to perform for emails'),
        // Parameters for create operation
        name: z.string().optional().describe('Internal name for the email (required for create)'),
        templateId: z.string().optional().describe('ID of the template to use (required for create)'),
        subject: z.string().optional().describe('Email subject line'),
        from: z.object({
          name: z.string().optional(),
          email: z.string().email()
        }).optional().describe('Sender information'),
        replyTo: z.string().email().optional().describe('Reply-to email address'),
        previewText: z.string().optional().describe('Preview text for email clients'),
        folderId: z.string().optional().describe('Folder ID for organization'),
        metadata: z.record(z.any()).optional().describe('Additional custom properties'),
        // Parameters for get/update operations
        id: z.string().optional().describe('Email ID (required for get, update)'),
        // Parameters for update operation
        state: z.enum(['DRAFT', 'PUBLISHED', 'SCHEDULED', 'ARCHIVED']).optional().describe('Email state'),
        // Parameters for list operation
        type: z.enum(['REGULAR', 'AUTOMATED', 'AB_TEST', 'FOLLOW_UP']).optional().describe('Filter by email type'),
        campaignId: z.string().optional().describe('Filter by campaign ID'),
        createdAfter: z.string().optional().describe('Filter emails created after this date (ISO 8601)'),
        createdBefore: z.string().optional().describe('Filter emails created before this date (ISO 8601)'),
        query: z.string().optional().describe('Text search query'),
        after: z.string().optional().describe('Pagination cursor'),
        // Common parameters
        limit: z.number().int().min(1).max(100).optional().describe('Maximum number of results'),
      };

      this.server.tool(
        'hubspotEmail',
        allEmailParams,
        async (params: any) => {
          try {
            const { operation, ...operationParams } = params;
            let selectedTool: ToolDefinition | undefined;

            switch (operation) {
              case 'create':
                selectedTool = emailTools.find(t => t.name === 'create');
                break;
              case 'get':
                selectedTool = emailTools.find(t => t.name === 'get');
                break;
              case 'update':
                selectedTool = emailTools.find(t => t.name === 'update');
                break;
              case 'list':
                selectedTool = emailTools.find(t => t.name === 'list');
                break;
              case 'recent':
                selectedTool = emailTools.find(t => t.name === 'recent');
                break;
              default:
                throw new Error(`Unknown email operation: ${operation}`);
            }

            if (!selectedTool || !selectedTool.handler) {
              throw new Error(`Handler not found for email operation: ${operation}`);
            }
          
            // Validate parameters against the tool's inputSchema
            if (selectedTool.inputSchema) {
              try {
                // This will throw an error if validation fails
                validateParams(operationParams, selectedTool.inputSchema, selectedTool.name);
              } catch (validationError) {
                throw new Error(`Error performing email operation: ${(validationError as Error).message}`);
              }
            }
          
            const result = await selectedTool.handler(operationParams);
            return {
              content: [{ type: 'text', text: JSON.stringify(result, null, 2) }]
            };

          } catch (error) {
            // Ensure error is an instance of Error
            const err = error instanceof Error ? error : new Error(String(error));
            return {
              content: [{ type: 'text', text: `Error performing email operation: ${err.message}` }],
              isError: true
            };
          }
        }
      );
    }

    /**
     * Start the server
     */
  };
}
