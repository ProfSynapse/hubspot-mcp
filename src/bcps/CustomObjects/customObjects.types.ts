/**
 * Custom Objects Types
 * Location: src/bcps/CustomObjects/customObjects.types.ts
 *
 * Type definitions for HubSpot custom object schemas and records.
 *
 * Used by:
 * - src/bcps/CustomObjects/customObjects.service.ts
 * - src/bcps/CustomObjects/*.ts (tool definitions)
 */

/**
 * Maximum inputs accepted by any HubSpot CRM batch endpoint.
 * Exceeding this returns a 400 from the API, so it is enforced client-side.
 */
export const BATCH_LIMIT = 100;

/**
 * Object type IDs for HubSpot's standard CRM objects. Custom objects use IDs of
 * the form `2-XXXXXXX`, allocated by HubSpot when the schema is created.
 */
export const STANDARD_OBJECT_TYPE_IDS: Record<string, string> = {
  contacts: '0-1',
  companies: '0-2',
  deals: '0-3',
  tickets: '0-5',
  products: '0-7',
  line_items: '0-8',
  quotes: '0-14'
};

/** Property value types supported by the schemas API. */
export type PropertyType =
  | 'string'
  | 'number'
  | 'date'
  | 'datetime'
  | 'enumeration'
  | 'bool';

/** How a property is rendered and edited in the HubSpot UI. */
export type PropertyFieldType =
  | 'text'
  | 'textarea'
  | 'number'
  | 'date'
  | 'select'
  | 'radio'
  | 'checkbox'
  | 'booleancheckbox'
  | 'file';

/** A single option for an `enumeration` property. */
export interface PropertyOption {
  label: string;
  value: string;
  description?: string;
  displayOrder?: number;
  hidden?: boolean;
}

/** A property definition within a custom object schema. */
export interface SchemaPropertyDefinition {
  name: string;
  label: string;
  type?: PropertyType;
  fieldType?: PropertyFieldType;
  description?: string;
  groupName?: string;
  options?: PropertyOption[];
  /**
   * Marks the property as a unique identifier. Unique properties can be used as
   * `idProperty` when reading or upserting records — the practical way to key
   * records off an external system's ID.
   */
  hasUniqueValue?: boolean;
  displayOrder?: number;
}

/** Singular/plural display labels for an object type. */
export interface ObjectTypeLabels {
  singular: string;
  plural: string;
}

/** Request body for creating a custom object schema. */
export interface CreateSchemaInput {
  /**
   * Internal name. Letters, numbers and underscores only, must start with a
   * letter, and is immutable once the schema exists.
   */
  name: string;
  labels: ObjectTypeLabels;
  primaryDisplayProperty: string;
  properties: SchemaPropertyDefinition[];
  requiredProperties?: string[];
  searchableProperties?: string[];
  secondaryDisplayProperties?: string[];
  /** Object type IDs this object may associate with, e.g. ['0-1', '0-2']. */
  associatedObjects?: string[];
  description?: string;
  allowSensitiveProperties?: boolean;
}

/**
 * Request body for updating a schema. `name` is intentionally absent — HubSpot
 * rejects attempts to rename an existing object type.
 */
export interface UpdateSchemaInput {
  labels?: ObjectTypeLabels;
  primaryDisplayProperty?: string;
  requiredProperties?: string[];
  searchableProperties?: string[];
  secondaryDisplayProperties?: string[];
  description?: string;
  restorable?: boolean;
}

/** A custom object schema as returned by the schemas API. */
export interface ObjectSchema {
  id: string;
  objectTypeId: string;
  fullyQualifiedName: string;
  name: string;
  labels: ObjectTypeLabels;
  primaryDisplayProperty?: string;
  secondaryDisplayProperties?: string[];
  requiredProperties?: string[];
  searchableProperties?: string[];
  properties?: Array<Record<string, any>>;
  associations?: Array<Record<string, any>>;
  description?: string;
  archived?: boolean;
  createdAt?: string;
  updatedAt?: string;
}

/** A custom object record. */
export interface CustomObjectRecord {
  id: string;
  properties: Record<string, any>;
  createdAt?: string;
  updatedAt?: string;
  archived?: boolean;
  associations?: Record<string, any>;
}

/** A page of records with an opaque forward cursor. */
export interface CustomObjectRecordPage {
  results: CustomObjectRecord[];
  total?: number;
  pagination?: { after: string };
}

/** Association to create alongside a new record. */
export interface RecordAssociationInput {
  /** Object type of the target record, e.g. 'contacts' or '2-12345'. */
  toObjectType: string;
  toObjectId: string;
  associationTypeId: number;
  associationCategory?: 'HUBSPOT_DEFINED' | 'USER_DEFINED' | 'INTEGRATOR_DEFINED';
}

/** Result of a batch operation, including per-input errors. */
export interface BatchRecordResult {
  status: string;
  results: CustomObjectRecord[];
  numErrors?: number;
  errors?: Array<Record<string, any>>;
}
