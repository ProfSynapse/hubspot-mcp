/**
 * Associations Tool Registration (stdio server)
 * Location: src/core/server-tools/associations.ts
 *
 * Registers the associations tools on the stdio/DXT MCP server, supplied as a
 * mixin so it composes onto HubspotBCPServer without the registrar bodies
 * changing. See src/core/server.ts for how the pieces are assembled.
 */

import { z } from 'zod';
import { HubspotServerBase, Constructor } from './base.js';
import { ToolDefinition, validateParams } from '../types.js';
import { associationTools } from '../../bcps/Associations/index.js';

export function AssociationsTools<TBase extends Constructor<HubspotServerBase>>(Base: TBase) {
  return class extends Base {
    registerAssociationsTools(): void {
      // Define a combined schema for all association operations
      const associationOperationEnum = z.enum(['create', 'createDefault', 'list', 'batchCreate', 'batchCreateDefault', 'batchRead', 'getAssociationTypes', 'getAssociationTypeReference']);
    
      // Consolidate all properties from individual association tools' inputSchemas
      const allAssociationParams = {
        operation: associationOperationEnum.describe('Operation to perform for associations'),
        // Common parameters
        fromObjectType: z.string().optional().describe('The type of the first object (e.g., "contacts", "companies")'),
        toObjectType: z.string().optional().describe('The type of the second object'),
        // Parameters for single operations
        fromObjectId: z.string().optional().describe('The ID of the first object (for single operations)'),
        toObjectId: z.string().optional().describe('The ID of the second object (for single operations)'),
        // Parameters for batch operations
        associations: z.array(z.any()).optional().describe('The associations to create (for batch operations)'),
        inputs: z.array(z.any()).optional().describe('The objects to read associations for (for batchRead)'),
        // Parameters for list operation
        objectType: z.string().optional().describe('The type of the object (for list operation)'),
        objectId: z.string().optional().describe('The ID of the object (for list operation)'),
        limit: z.number().int().min(1).max(500).optional().describe('Maximum number of results (for list operation)'),
        after: z.string().optional().describe('Pagination cursor (for list operation)'),
        // Parameters for association types
        associationCategory: z.string().optional().describe('The category of the association'),
        associationTypeId: z.number().optional().describe('The ID of the association type'),
        types: z.array(z.any()).optional().describe('The types of associations to create'),
      };

      this.server.tool(
        'hubspotAssociation',
        allAssociationParams,
        async (params: any) => {
          try {
            const { operation, ...operationParams } = params;
            let selectedTool: ToolDefinition | undefined;

            switch (operation) {
              case 'create':
                selectedTool = associationTools.find(t => t.name === 'createAssociation');
                break;
              case 'createDefault':
                selectedTool = associationTools.find(t => t.name === 'createDefaultAssociation');
                break;
              case 'list':
                selectedTool = associationTools.find(t => t.name === 'listAssociations');
                break;
              case 'batchCreate':
                selectedTool = associationTools.find(t => t.name === 'batchCreateAssociations');
                break;
              case 'batchCreateDefault':
                selectedTool = associationTools.find(t => t.name === 'batchCreateDefaultAssociations');
                break;
              case 'batchRead':
                selectedTool = associationTools.find(t => t.name === 'batchReadAssociations');
                break;
              case 'getAssociationTypes':
                selectedTool = associationTools.find(t => t.name === 'getAssociationTypes');
                break;
              case 'getAssociationTypeReference':
                selectedTool = associationTools.find(t => t.name === 'getAssociationTypeReference');
                break;
              default:
                throw new Error(`Unknown association operation: ${operation}`);
            }

            if (!selectedTool || !selectedTool.handler) {
              throw new Error(`Handler not found for association operation: ${operation}`);
            }
          
            // Special handling for parameter mapping
            // Map parameters from the combined schema to the expected schema for specific operations
            if (operation === 'list') {
              if (operationParams.objectType && !operationParams.fromObjectType) {
                operationParams.fromObjectType = operationParams.objectType;
              }
            
              if (operationParams.objectId && !operationParams.fromObjectId) {
                operationParams.fromObjectId = operationParams.objectId;
              }
            }
          
            // Special handling for batchRead operation
            if (operation === 'batchRead' && !operationParams.fromObjectType && 
                operationParams.inputs && operationParams.inputs.length > 0 && 
                operationParams.inputs[0].type) {
              operationParams.fromObjectType = operationParams.inputs[0].type;
              console.log(`Server extracted fromObjectType from inputs: ${operationParams.fromObjectType}`);
            }
          
            // Validate parameters against the tool's inputSchema
            if (selectedTool.inputSchema) {
              try {
                // This will throw an error if validation fails
                validateParams(operationParams, selectedTool.inputSchema, selectedTool.name);
              } catch (validationError) {
                throw new Error(`Error performing association operation: ${(validationError as Error).message}`);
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
              content: [{ type: 'text', text: `Error performing association operation: ${err.message}` }],
              isError: true
            };
          }
        }
      );
    }

    /**
     * Register BlogPosts tools
     */
  };
}
