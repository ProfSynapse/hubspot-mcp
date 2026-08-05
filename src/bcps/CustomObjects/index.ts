/**
 * CustomObjects BCP
 *
 * Tools for HubSpot custom objects — both the object type definitions
 * (schemas) and the records stored against them.
 *
 * The two halves are used in sequence: schema operations tell you which object
 * types exist and what their properties are called, and record operations act
 * on instances of those types using the objectTypeId a schema lookup returns.
 */

import { BCP } from '../../core/types.js';

import { tool as listSchemasTool } from './schemas.list.js';
import { tool as getSchemaTool } from './schemas.get.js';
import { tool as createSchemaTool } from './schemas.create.js';
import { tool as updateSchemaTool } from './schemas.update.js';
import { tool as deleteSchemaTool } from './schemas.delete.js';

import { tool as createRecordTool } from './records.create.js';
import { tool as getRecordTool } from './records.get.js';
import { tool as updateRecordTool } from './records.update.js';
import { tool as deleteRecordTool } from './records.delete.js';
import { tool as listRecordsTool } from './records.list.js';
import { tool as searchRecordsTool } from './records.search.js';
import { tool as batchCreateRecordsTool } from './records.batchCreate.js';
import { tool as batchReadRecordsTool } from './records.batchRead.js';

/**
 * CustomObjects BCP definition
 */
export const bcp: BCP = {
  domain: 'CustomObjects',
  description: 'HubSpot custom object type (schema) and record management',
  tools: [
    // Schema (object type) operations
    listSchemasTool,
    getSchemaTool,
    createSchemaTool,
    updateSchemaTool,
    deleteSchemaTool,
    // Record operations
    createRecordTool,
    getRecordTool,
    updateRecordTool,
    deleteRecordTool,
    listRecordsTool,
    searchRecordsTool,
    batchCreateRecordsTool,
    batchReadRecordsTool
  ]
};

export * from './customObjects.types.js';
export { CustomObjectsService } from './customObjects.service.js';
