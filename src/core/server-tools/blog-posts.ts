/**
 * Blog posts Tool Registration (stdio server)
 * Location: src/core/server-tools/blog-posts.ts
 *
 * Registers the blog posts tools on the stdio/DXT MCP server, supplied as a
 * mixin so it composes onto HubspotBCPServer without the registrar bodies
 * changing. See src/core/server.ts for how the pieces are assembled.
 */

import { z } from 'zod';
import { HubspotServerBase, Constructor } from './base.js';

export function BlogPostsTools<TBase extends Constructor<HubspotServerBase>>(Base: TBase) {
  return class extends Base {
    registerBlogPostsTools(): void {
      // Register the main BlogPosts tool
      this.server.tool(
        'hubspotBlogPost',
        {
          operation: z.enum(['create', 'get', 'update', 'recent']).describe('Operation to perform'),
        
          // Parameters for create operation
          name: z.string().optional().describe('Blog post title (required for create operation)'),
          contentGroupId: this.createContentGroupIdSchema().optional(),
          slug: z.string().optional().describe('URL slug for the blog post'),
          blogAuthorId: z.string().optional().describe('ID of the blog author'),
          metaDescription: z.string().optional().describe('Meta description for the blog post'),
          postBody: z.string().optional().describe('HTML content of the blog post'),
          featuredImage: z.string().optional().describe('URL of the featured image'),
          useFeaturedImage: z.boolean().optional().describe('Whether to include a featured image'),
          state: z.enum(['DRAFT', 'PUBLISHED', 'SCHEDULED']).optional().describe('Publish state of the post'),
        
          // Parameters for get/update operations
          id: z.string().optional().describe('Blog post ID (required for get and update operations)'),
        
          // Parameters for update operation
          updateDraftOnly: z.boolean().optional().describe('Whether to update only the draft version (true) or publish changes immediately (false)'),
        
          // Common parameters
          limit: z.number().int().min(1).max(100).default(10).describe('Maximum number of results (for recent operations)'),
          tagIds: z.array(z.string()).optional().describe('IDs of tags to associate with the post')
        },
        async (params) => {
          try {
            const { operation } = params;
          
            // Validate operation-specific parameters
            switch (operation) {
              case 'create':
                if (!params.name) {
                  throw new Error('Blog post title is required for create operation');
                }
                if (!params.contentGroupId) {
                  throw new Error('Content group ID is required for create operation');
                }
                break;
              case 'get':
              case 'update':
                if (!params.id) {
                  throw new Error('Blog post ID is required for get and update operations');
                }
                break;
            }
          
            // Dispatch to the appropriate operation
            let result;
            switch (operation) {
              case 'create':
                // Prepare blog post properties
                const properties: Record<string, any> = {
                  name: params.name,
                  contentGroupId: params.contentGroupId,
                  ...(params.slug && { slug: params.slug }),
                  ...(params.blogAuthorId && { blogAuthorId: params.blogAuthorId }),
                  ...(params.metaDescription && { metaDescription: params.metaDescription }),
                  ...(params.postBody && { postBody: params.postBody }),
                  ...(params.featuredImage && { featuredImage: params.featuredImage }),
                  ...(params.useFeaturedImage !== undefined && { useFeaturedImage: params.useFeaturedImage }),
                  ...(params.state && { state: params.state }),
                  ...(params.tagIds && { tagIds: params.tagIds })
                };
              
                result = await this.apiClient.createBlogPost(properties);
                break;
              
              case 'get':
                result = await this.apiClient.getBlogPost(params.id as string);
                break;
              
              case 'update':
                // Prepare update properties
                const updateProps: Record<string, any> = {
                  ...(params.name && { name: params.name }),
                  ...(params.slug && { slug: params.slug }),
                  ...(params.blogAuthorId && { blogAuthorId: params.blogAuthorId }),
                  ...(params.metaDescription && { metaDescription: params.metaDescription }),
                  ...(params.postBody && { postBody: params.postBody }),
                  ...(params.featuredImage && { featuredImage: params.featuredImage }),
                  ...(params.useFeaturedImage !== undefined && { useFeaturedImage: params.useFeaturedImage }),
                  ...(params.tagIds && { tagIds: params.tagIds })
                };
              
                if (params.updateDraftOnly) {
                  result = await this.apiClient.updateBlogPostDraft(params.id as string, updateProps);
                } else {
                  result = await this.apiClient.updateBlogPost(params.id as string, updateProps);
                }
                break;
              
              
              case 'recent':
                result = await this.apiClient.getRecentBlogPosts(params.limit);
                break;
              
              default:
                throw new Error(`Unknown operation: ${operation}`);
            }
          
            return {
              content: [{ type: 'text', text: JSON.stringify(result, null, 2) }]
            };
          } catch (error) {
            const errorMessage = error instanceof Error ? error.message : String(error);
            console.error(`DXT Error in operation:`, errorMessage);
            return {
              content: [{ type: 'text', text: `Error: ${errorMessage}` }],
              isError: true
            };
          }
        }
      );
    }

    /**
     * Register Deals tools
     */
  };
}
