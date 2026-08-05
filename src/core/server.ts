/**
 * MCP Server with BCP Architecture (stdio)
 * Location: src/core/server.ts
 *
 * Model Context Protocol server with Bounded Context Packs for HubSpot.
 *
 * ## This is the stdio path, and it is live
 *
 * Reached only by a *dynamic* import in `src/index.ts`
 * (`await import('./core/server.js')`), which is why a grep for static imports
 * makes it look unused. It backs the DXT desktop extension
 * (`manifest.json` -> `build/index.js`). The HTTP server is a separate path
 * entirely — `src/http-server-sdk.ts` via the meta-tools registry — so a BCP
 * registered there is NOT automatically exposed over stdio; it needs a
 * registrar here too.
 *
 * ## Why this file is a façade
 *
 * This was a single 1,531-line class in which ten `registerXTools()` methods
 * accounted for ~1,160 lines. Each domain's registration now lives in
 * `src/core/server-tools/<domain>.ts` as a mixin over the shared
 * `HubspotServerBase` (the MCP server, the API client, the boot-time metadata
 * caches, and the zod schemas derived from them).
 *
 * `init()` and `registerAllTools()` stay here rather than on the base, because
 * only the fully composed class can see every mixin's registrar.
 *
 * Adding a domain: write `src/core/server-tools/<domain>.ts` exporting a mixin,
 * add it to the composition chain, and call its registrar in
 * `registerAllTools()`.
 */

import { HubspotServerBase } from './server-tools/base.js';
import { CompaniesTools } from './server-tools/companies.js';
import { ContactsTools } from './server-tools/contacts.js';
import { NotesTools } from './server-tools/notes.js';
import { AssociationsTools } from './server-tools/associations.js';
import { BlogPostsTools } from './server-tools/blog-posts.js';
import { DealsTools } from './server-tools/deals.js';
import { QuotesTools } from './server-tools/quotes.js';
import { ProductsTools } from './server-tools/products.js';
import { PropertiesTools } from './server-tools/properties.js';
import { EmailsTools } from './server-tools/emails.js';

export { HubspotServerBase } from './server-tools/base.js';

/**
 * HubSpot BCP server for the stdio transport.
 *
 * The composition order carries no meaning — the registrars are independent and
 * none overrides another.
 */
export class HubspotBCPServer extends CompaniesTools(
  ContactsTools(
    NotesTools(
      AssociationsTools(
        BlogPostsTools(
          DealsTools(
            QuotesTools(ProductsTools(PropertiesTools(EmailsTools(HubspotServerBase))))
          )
        )
      )
    )
  )
) {
  /**
   * Fetch the metadata the tool schemas depend on, then register the tools.
   *
   * Order matters: the property-group, blog and deal-stage caches feed the
   * dynamic zod enums, so registration has to come second or the schemas are
   * built from empty caches.
   */
  public async init(): Promise<void> {
    console.error('[HUBSPOT-MCP] Starting server initialization...');

    await this.fetchPropertyGroups();

    console.error('[HUBSPOT-MCP] Registering all tools...');
    this.registerAllTools();
    console.error('[HUBSPOT-MCP] Tools registered, initialization complete');
  }

  /**
   * Register every domain's tools.
   *
   * Lives on the façade rather than the base because each registrar arrives via
   * a mixin, and the base has no knowledge of them.
   */
  private registerAllTools(): void {
    this.registerCompaniesTools();
    this.registerContactsTools();
    this.registerBlogPostsTools();
    this.registerNotesTools();
    this.registerAssociationsTools();
    this.registerQuotesTools();
    this.registerDealsTools();
    this.registerProductsTools();
    this.registerPropertiesTools();
    this.registerEmailsTools();
  }
}

/**
 * Create and start a HubSpot BCP Server
 *
 * @param apiKey - HubSpot API key
 * @returns HubspotBCPServer instance
 */
export async function createServer(apiKey: string): Promise<HubspotBCPServer> {
  console.error('[HUBSPOT-MCP] createServer called with apiKey:', apiKey ? 'present' : 'missing');
  const server = new HubspotBCPServer(apiKey);
  console.error('[HUBSPOT-MCP] HubspotBCPServer instance created');

  // Initialize server (fetch property groups and register tools)
  await server.init();

  await server.start();
  console.error('[HUBSPOT-MCP] Server started successfully');
  return server;
}
