/**
 * HubSpot API Client
 * Location: src/core/hubspot-client.ts
 *
 * Type-safe interface to the HubSpot API, organized by domain to match the BCP
 * architecture.
 *
 * ## Why this file is a façade
 *
 * This was a single 1,716-line class covering ten unrelated domains — companies,
 * contacts, blog posts, notes, products, emails, quotes, associations,
 * properties and deals — which meant every domain change touched the same file
 * and no domain could be read on its own.
 *
 * Each domain now lives in `src/core/hubspot/<domain>.ts` as a mixin over the
 * shared `HubspotClientBase` (the SDK client, the association engine, and the
 * one `handleApiError`). The mixins are composed back into a single class here,
 * so `HubspotApiClient` keeps exactly the surface it always had and none of the
 * call sites needed to change.
 *
 * Adding a domain: write `src/core/hubspot/<domain>.ts` exporting a mixin, then
 * add it to the composition chain below. Nothing else moves.
 *
 * Used by: src/bcps/{Companies,Contacts,Deals,BlogPosts}/*.ts,
 * src/core/server.ts, src/health/health-check.ts
 */

import { HubspotClientBase } from './hubspot/base.js';
import { CompaniesApi } from './hubspot/companies.js';
import { ContactsApi } from './hubspot/contacts.js';
import { BlogPostsApi } from './hubspot/blog-posts.js';
import { NotesApi } from './hubspot/notes.js';
import { ProductsApi } from './hubspot/products.js';
import { EmailsApi } from './hubspot/emails.js';
import { QuotesApi } from './hubspot/quotes.js';
import { AssociationsApi } from './hubspot/associations.js';
import { PropertiesApi } from './hubspot/properties.js';
import { DealsApi } from './hubspot/deals.js';

export { HubspotClientBase } from './hubspot/base.js';

/**
 * HubSpot API client.
 *
 * The composition order carries no meaning — the domains are independent and
 * none overrides another.
 */
export class HubspotApiClient extends CompaniesApi(
  ContactsApi(
    BlogPostsApi(
      NotesApi(
        ProductsApi(
          EmailsApi(QuotesApi(AssociationsApi(PropertiesApi(DealsApi(HubspotClientBase)))))
        )
      )
    )
  )
) {}

/**
 * Create a HubSpot API client instance
 *
 * @param apiKey - HubSpot API key
 * @returns HubSpot API client instance
 */
export function createHubspotApiClient(apiKey: string): HubspotApiClient {
  return new HubspotApiClient(apiKey);
}
