/**
 * Properties Tool Registration (stdio server)
 * Location: src/core/server-tools/properties.ts
 *
 * Registers the properties tools on the stdio/DXT MCP server, supplied as a
 * mixin so it composes onto HubspotBCPServer without the registrar bodies
 * changing. See src/core/server.ts for how the pieces are assembled.
 */

import { z } from 'zod';
import { HubspotServerBase, Constructor } from './base.js';
import { ToolDefinition, validateParams } from '../types.js';
import { propertiesTools } from '../../bcps/Properties/index.js';

export function PropertiesTools<TBase extends Constructor<HubspotServerBase>>(Base: TBase) {
  return class extends Base {
    registerPropertiesTools(): void {
      // Define a combined schema for all property operations
      const propertyOperationEnum = z.enum(['list', 'get', 'create', 'update', 'listGroups', 'getGroup', 'createGroup', 'updateGroup']);
    
      // Consolidate all properties from individual property tools' inputSchemas
      const allPropertyParams = {
        operation: propertyOperationEnum.describe('Operation to perform for properties'),
        // Common parameters
        objectType: z.string().optional().describe('The HubSpot object type (contacts, companies, deals, tickets, etc.)'),
        // Parameters for property operations
        propertyName: z.string().optional().describe('The name of the property (required for get and update operations)'),
        name: z.string().optional().describe('The internal name of the property (required for create operation)'),
        label: z.string().optional().describe('The display label for the property'),
        description: z.string().optional().describe('Description of the property'),
        groupName: this.createGroupNameSchema().describe('Property group name (use listGroups operation to see available groups)'),

        type: z.enum(['string', 'number', 'date', 'datetime', 'enumeration', 'bool']).optional().describe('The data type of the property'),
        fieldType: z.enum(['text', 'textarea', 'select', 'radio', 'checkbox', 'date', 'file', 'number']).optional().describe('The form field type for the property'),
        options: z.array(z.object({
          label: z.string(),
          value: z.string(),
          displayOrder: z.number().optional(),
          hidden: z.boolean().optional()
        })).optional().describe('Array of options for enumeration type properties'),
        formField: z.boolean().optional().describe('Whether the property should appear in forms'),
        displayOrder: z.number().optional().describe('Display order for the property'),
        hidden: z.boolean().optional().describe('Whether the property is hidden'),
        hasUniqueValue: z.boolean().optional().describe('Whether the property values must be unique'),
        calculationFormula: z.string().optional().describe('Formula for calculated properties'),
        // Parameters for property group operations
        displayName: z.string().optional().describe('The display name for the property group'),
      };

      this.server.tool(
        'hubspotProperty',
        allPropertyParams,
        async (params: any) => {
          try {
            const { operation, ...operationParams } = params;
            let selectedTool: ToolDefinition | undefined;

            switch (operation) {
              case 'list':
                selectedTool = propertiesTools.find(t => t.name === 'listProperties');
                break;
              case 'get':
                selectedTool = propertiesTools.find(t => t.name === 'getProperty');
                break;
              case 'create':
                selectedTool = propertiesTools.find(t => t.name === 'createProperty');
                break;
              case 'update':
                selectedTool = propertiesTools.find(t => t.name === 'updateProperty');
                break;
              case 'listGroups':
                selectedTool = propertiesTools.find(t => t.name === 'listPropertyGroups');
                break;
              case 'getGroup':
                selectedTool = propertiesTools.find(t => t.name === 'getPropertyGroup');
                break;
              case 'createGroup':
                selectedTool = propertiesTools.find(t => t.name === 'createPropertyGroup');
                break;
              case 'updateGroup':
                selectedTool = propertiesTools.find(t => t.name === 'updatePropertyGroup');
                break;
              default:
                throw new Error(`Unknown property operation: ${operation}`);
            }

            if (!selectedTool || !selectedTool.handler) {
              throw new Error(`Handler not found for property operation: ${operation}`);
            }
          
            // Validate parameters against the tool's inputSchema
            if (selectedTool.inputSchema) {
              try {
                // This will throw an error if validation fails
                validateParams(operationParams, selectedTool.inputSchema, selectedTool.name);
              } catch (validationError) {
                throw new Error(`Error performing property operation: ${(validationError as Error).message}`);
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
              content: [{ type: 'text', text: `Error performing property operation: ${err.message}` }],
              isError: true
            };
          }
        }
      );
    }

    /**
     * Register Emails tools
     */
  };
}
