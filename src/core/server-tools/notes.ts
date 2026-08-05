/**
 * Notes Tool Registration (stdio server)
 * Location: src/core/server-tools/notes.ts
 *
 * Registers the notes tools on the stdio/DXT MCP server, supplied as a
 * mixin so it composes onto HubspotBCPServer without the registrar bodies
 * changing. See src/core/server.ts for how the pieces are assembled.
 */

import { z } from 'zod';
import { HubspotServerBase, Constructor } from './base.js';
import { ToolDefinition, validateParams } from '../types.js';
import { noteTools } from '../../bcps/Notes/index.js';

export function NotesTools<TBase extends Constructor<HubspotServerBase>>(Base: TBase) {
  return class extends Base {
    registerNotesTools(): void {
      // Define a combined schema for all note operations
      // This requires careful merging of individual tool schemas
      const noteOperationEnum = z.enum(['create', 'get', 'update', 'list', 'recent']);
    
      // Consolidate all properties from individual note tools' inputSchemas
      // This is a simplified approach; a more robust solution might involve dynamic schema generation
      // or a more complex Zod schema that varies based on 'operation'.
      const allNoteParams = {
        operation: noteOperationEnum.describe('Operation to perform for notes'),
        // Params for createNote
        content: z.string().optional().describe('Content of the note (required for create)'),
        // ownerId is used by create and update
        ownerId: z.string().optional().describe('HubSpot owner ID for the note'),
        // metadata is used by create and update
        metadata: z.record(z.string().or(z.number()).or(z.boolean())).optional().describe('Custom properties for the note'),
        // id is used by get, update
        id: z.string().optional().describe('Note ID (required for get, update)'),
        // Params for listNotes
        startTimestamp: z.string().optional().describe('Start timestamp for list filter (ISO 8601)'),
        endTimestamp: z.string().optional().describe('End timestamp for list filter (ISO 8601)'),
        // after is used by listNotes
        after: z.string().optional().describe('Pagination cursor for listNotes'),
        // limit is used by listNotes and getRecentNotes
        limit: z.number().int().min(1).max(100).optional().describe('Maximum number of results'),
      };

      this.server.tool(
        'hubspotNote',
        allNoteParams,
        async (params: any) => {
          try {
            const { operation, ...operationParams } = params;
            let selectedTool: ToolDefinition | undefined;

            switch (operation) {
              case 'create':
                selectedTool = noteTools.find(t => t.name === 'createNote');
                break;
              case 'get':
                selectedTool = noteTools.find(t => t.name === 'getNote');
                break;
              case 'update':
                selectedTool = noteTools.find(t => t.name === 'updateNote');
                break;
              case 'list':
                selectedTool = noteTools.find(t => t.name === 'listNotes');
                break;
              case 'recent':
                selectedTool = noteTools.find(t => t.name === 'getRecentNotes');
                break;
              default:
                throw new Error(`Unknown note operation: ${operation}`);
            }

            if (!selectedTool || !selectedTool.handler) {
              throw new Error(`Handler not found for note operation: ${operation}`);
            }
          
            // Validate parameters against the tool's inputSchema
            if (selectedTool.inputSchema) {
              try {
                // This will throw an error if validation fails
                validateParams(operationParams, selectedTool.inputSchema, selectedTool.name);
              } catch (validationError) {
                throw new Error(`Error performing note operation: ${(validationError as Error).message}`);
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
              content: [{ type: 'text', text: `Error performing note operation: ${err.message}` }],
              isError: true
            };
          }
        }
      );
    }

    /**
     * Register Associations tools
     */
  };
}
