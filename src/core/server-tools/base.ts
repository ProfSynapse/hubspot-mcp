/**
 * HubSpot MCP Server Base (stdio)
 * Location: src/core/server-tools/base.ts
 *
 * State and startup machinery shared by every tool-registration mixin: the MCP
 * server, the API client, the metadata caches populated at boot, and the
 * dynamic zod schemas built from them.
 *
 * Splitting registration by domain only works because these live in exactly one
 * place — see src/core/server.ts for the composition.
 */

import { createHubspotApiClient, HubspotApiClient } from '../hubspot-client.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

/** Constructor shape a mixin can extend. Required by the TypeScript mixin pattern. */
export type Constructor<T = {}> = new (...args: any[]) => T;

export class HubspotServerBase {
  protected server: McpServer;
  protected apiClient: HubspotApiClient;
  protected propertyGroupsCache = new Map<string, string[]>();
  protected blogsCache = new Map<string, string>(); // blogId -> blogName
  protected dealStagesCache = new Map<string, string>(); // stageId -> stageName

  /**
   * Create a new HubSpot BCP Server
   * 
   * @param apiKey - HubSpot API key
   */
  constructor(apiKey: string) {
    console.error('[HUBSPOT-MCP] HubspotBCPServer constructor called');
    
    // Create API client
    console.error('[HUBSPOT-MCP] Creating HubSpot API client...');
    this.apiClient = createHubspotApiClient(apiKey);
    console.error('[HUBSPOT-MCP] API client created');
    
    // Create MCP server
    console.error('[HUBSPOT-MCP] Creating MCP server...');
    this.server = new McpServer({
      name: 'hubspot-mcp',
      version: '0.1.0',
      description: 'HubSpot Desktop Extension (DXT) with BCP Architecture'
    });
    console.error('[HUBSPOT-MCP] MCP server created');
    
    // Tools will be registered after initialization in init() method
    console.error('[HUBSPOT-MCP] Constructor complete, tools will be registered after init');
  }
  
  /**
   * Initialize server by fetching property groups and registering tools
   */


  /**
   * Fetch property groups, blogs, and deal stages at startup
   */
  protected async fetchPropertyGroups(): Promise<void> {
    await Promise.all([
      this.fetchPropertyGroupsForObjects(),
      this.fetchAvailableBlogs(),
      this.fetchDealStages()
    ]);
  }

  /**
   * Fetch property groups for common object types at startup
   */
  protected async fetchPropertyGroupsForObjects(): Promise<void> {
    const commonObjectTypes = ['contacts', 'companies', 'deals', 'tickets'];
    
    for (const objectType of commonObjectTypes) {
      try {
        console.error(`[HUBSPOT-MCP] Fetching property groups for ${objectType}...`);
        
        // Create a temporary PropertiesService instance to fetch groups
        const { PropertiesService } = await import('../../bcps/Properties/properties.service.js');
        const tempConfig = {
          hubspotAccessToken: process.env.HUBSPOT_ACCESS_TOKEN || '',
        };
        
        if (!tempConfig.hubspotAccessToken) {
          console.error(`[HUBSPOT-MCP] No access token available, skipping group fetch`);
          break;
        }
        
        const service = new PropertiesService(tempConfig);
        await service.init();
        
        const groups = await service.getPropertyGroups(objectType);
        const groupNames = groups.map(g => g.name).filter(name => name && name.trim());
        
        this.propertyGroupsCache.set(objectType, groupNames);
        console.error(`[HUBSPOT-MCP] Cached ${groupNames.length} groups for ${objectType}:`, groupNames.slice(0, 3).join(', ') + (groupNames.length > 3 ? '...' : ''));
        
      } catch (error) {
        console.error(`[HUBSPOT-MCP] Failed to fetch property groups for ${objectType}:`, (error as Error).message);
        // Continue with other object types, don't fail completely
      }
    }
  }

  /**
   * Fetch available blogs at startup
   */
  protected async fetchAvailableBlogs(): Promise<void> {
    try {
      console.error('[HUBSPOT-MCP] Fetching available blogs...');
      
      const accessToken = process.env.HUBSPOT_ACCESS_TOKEN;
      if (!accessToken) {
        console.error('[HUBSPOT-MCP] No access token available, skipping blog fetch');
        return;
      }
      
      // Use the API client to fetch blogs
      const blogs = await this.apiClient.getBlogs(50, 0); // Get up to 50 blogs
      
      // Cache blog ID -> name mapping
      blogs.forEach(blog => {
        if (blog.id && blog.name) {
          this.blogsCache.set(blog.id.toString(), blog.name);
        }
      });
      
      console.error(`[HUBSPOT-MCP] Cached ${blogs.length} blogs:`, Array.from(this.blogsCache.values()).slice(0, 3).join(', ') + (blogs.length > 3 ? '...' : ''));
      
    } catch (error) {
      console.error('[HUBSPOT-MCP] Failed to fetch blogs:', (error as Error).message);
      // Continue without cached blogs - users can still use list operation
    }
  }

  /**
   * Fetch available deal stages at startup
   */
  protected async fetchDealStages(): Promise<void> {
    try {
      console.error('[HUBSPOT-MCP] Fetching available deal stages...');
      
      const accessToken = process.env.HUBSPOT_ACCESS_TOKEN;
      if (!accessToken) {
        console.error('[HUBSPOT-MCP] No access token available, skipping deal stages fetch');
        return;
      }
      
      // Create a temporary DealsService instance to fetch stages
      const { DealsService } = await import('../../bcps/Deals/deals.service.js');
      const tempConfig = {
        hubspotAccessToken: accessToken,
      };
      
      const service = new DealsService(tempConfig);
      await service.init();
      
      const stages = await service.getAllDealStages();
      
      // Cache stage ID -> stage name with pipeline context
      stages.forEach(stage => {
        const stageLabel = `${stage.stageName} (${stage.pipelineName})`;
        this.dealStagesCache.set(stage.stageId, stageLabel);
      });
      
      console.error(`[HUBSPOT-MCP] Cached ${stages.length} deal stages:`, Array.from(this.dealStagesCache.values()).slice(0, 3).join(', ') + (stages.length > 3 ? '...' : ''));
      
    } catch (error) {
      console.error('[HUBSPOT-MCP] Failed to fetch deal stages:', (error as Error).message);
      // Continue without cached stages - users can still create deals
    }
  }

  /**
   * Get property groups for a specific object type from cache
   */
  protected getPropertyGroups(objectType: string): string[] {
    return this.propertyGroupsCache.get(objectType) || [];
  }

  /**
   * Create dynamic groupName schema based on cached property groups
   */
  protected createGroupNameSchema() {
    // Collect all unique group names across all object types
    const allGroups = new Set<string>();
    
    for (const groups of this.propertyGroupsCache.values()) {
      groups.forEach(group => allGroups.add(group));
    }
    
    const groupArray = Array.from(allGroups);
    
    // If we have cached groups, create an enum, otherwise allow any string
    if (groupArray.length > 0) {
      console.error(`[HUBSPOT-MCP] Creating dynamic groupName enum with ${groupArray.length} options:`, groupArray.slice(0, 5).join(', ') + (groupArray.length > 5 ? '...' : ''));
      return z.enum(groupArray as [string, ...string[]]);
    } else {
      console.error('[HUBSPOT-MCP] No cached groups found, using string schema for groupName');
      return z.string();
    }
  }

  /**
   * Create dynamic contentGroupId schema based on cached blogs
   */
  protected createContentGroupIdSchema() {
    const blogIds = Array.from(this.blogsCache.keys());
    
    // If we have cached blogs, create an enum with IDs, otherwise allow any string
    if (blogIds.length > 0) {
      console.error(`[HUBSPOT-MCP] Creating dynamic contentGroupId enum with ${blogIds.length} blog options`);
      return z.enum(blogIds as [string, ...string[]]).describe(`Blog ID to publish to. Available blogs: ${Array.from(this.blogsCache.entries()).map(([id, name]) => `${id} (${name})`).join(', ')}`);
    } else {
      console.error('[HUBSPOT-MCP] No cached blogs found, using string schema for contentGroupId');
      return z.string().describe('Blog ID to publish to (use list operation to see available blogs)');
    }
  }

  /**
   * Create dynamic dealstage schema based on cached deal stages
   */
  protected createDealStageSchema() {
    const stageIds = Array.from(this.dealStagesCache.keys());
    
    // If we have cached deal stages, create an enum with IDs, otherwise allow any string
    if (stageIds.length > 0) {
      console.error(`[HUBSPOT-MCP] Creating dynamic dealstage enum with ${stageIds.length} stage options`);
      return z.enum(stageIds as [string, ...string[]]).describe(`Deal stage ID within the pipeline. Available stages: ${Array.from(this.dealStagesCache.entries()).map(([id, name]) => `${id} (${name})`).join(', ')}`);
    } else {
      console.error('[HUBSPOT-MCP] No cached deal stages found, using string schema for dealstage');
      return z.string().describe('Deal stage ID within the pipeline');
    }
  }

  /**
   * Register all tools from all BCPs
   */


  /**
   * Get available BCPs
   */
  protected getAvailableBCPs(): string[] {
    return ['Companies', 'Contacts', 'Deals', 'Notes', 'Associations', 'Quotes', 'Products', 'Properties', 'Emails'];
  }


  /**
   * Start the server
   */
  async start(): Promise<void> {
    console.error('[HUBSPOT-MCP] Server start() method called');
    
    try {
      // Create and connect the transport with timeout handling
      console.error('[HUBSPOT-MCP] Creating StdioServerTransport...');
      const transport = new StdioServerTransport();
      console.error('[HUBSPOT-MCP] Transport created');
      
      // Add timeout handling for server startup
      console.error('[HUBSPOT-MCP] Connecting to transport...');
      const connectPromise = this.server.connect(transport);
      const timeoutPromise = new Promise((_, reject) => {
        setTimeout(() => reject(new Error('Server startup timeout after 30 seconds')), 30000);
      });
      
      await Promise.race([connectPromise, timeoutPromise]);
      console.error('[HUBSPOT-MCP] Connected to transport successfully');
      
      // Use stderr for logging to avoid interfering with the JSON-RPC protocol
      console.error('HubSpot DXT Extension started successfully');
      console.error('Available tools:');
      console.error('- hubspotCompany: Company operations (create, get, update, search, recent)');
      console.error('- hubspotContact: Contact operations (create, get, update, search, recent)');
      console.error('- hubspotDeal: Deal operations (create, get, update, search, recent, batch)');
      console.error('- hubspotBlogPost: Blog post operations (create, get, update, recent)');
      console.error('- hubspotNote: Note operations (create, get, update, list, recent, associations)');
      console.error('- hubspotAssociation: Association operations (create, read relationships, batch)');
      console.error('- hubspotQuote: Quote operations (create, get, update, search, recent, line items)');
      console.error('- hubspotProduct: Product operations (get, list, search)');
      console.error('- hubspotProperty: Property operations (list, get, create, update, property groups)');
      console.error('- hubspotEmail: Email operations (create, get, update, list, recent)');
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      console.error('Failed to start DXT server:', errorMessage);
      throw error;
    }
  }
  
  /**
   * Get the API client
   */
  getApiClient(): HubspotApiClient {
    return this.apiClient;
  }
  
  /**
   * Get the MCP server instance
   */
  getServer(): McpServer {
    return this.server;
  }
}
