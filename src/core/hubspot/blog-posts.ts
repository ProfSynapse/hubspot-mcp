/**
 * HubSpot Blog posts API
 * Location: src/core/hubspot/blog-posts.ts
 *
 * Blog posts methods of the HubSpot client, supplied as a mixin so they compose
 * onto one façade class without the call sites having to know they were split.
 * See src/core/hubspot-client.ts for how the pieces are assembled.
 */

import { HubspotClientBase, Constructor } from './base.js';

export function BlogPostsApi<TBase extends Constructor<HubspotClientBase>>(Base: TBase) {
  return class extends Base {

    /**
     * Create a blog post
     * 
     * @param properties - Blog post properties
     * @returns Created blog post data
     */
    async createBlogPost(properties: Record<string, any>): Promise<any> {
      try {
        // Validate required properties
        if (!properties.contentGroupId) {
          throw new Error('Content group ID is required for create operation');
        }
      
        // Use fetch directly to create a blog post
        const accessToken = this.getAccessToken();
      
        const url = 'https://api.hubapi.com/cms/v3/blogs/posts';
      
        const headers = {
          'Authorization': `Bearer ${accessToken}`,
          'Content-Type': 'application/json'
        };
      
        const response = await fetch(url, {
          method: 'POST',
          headers,
          body: JSON.stringify(properties)
        });
      
        if (!response.ok) {
          const errorData = await response.json();
          throw new Error(`Failed to create blog post: ${errorData.message || response.statusText}`);
        }
      
        const data = await response.json();
      
        // Return the response directly to avoid type issues
        return this.formatResponse(data);
      } catch (error) {
        return this.handleApiError(error, 'createBlogPost');
      }
    }

    /**
     * Get blog post by ID
     * 
     * @param id - Blog post ID
     * @returns Blog post data
     */
    async getBlogPost(id: string): Promise<any> {
      try {
        // Use fetch directly to get a blog post
        const accessToken = this.getAccessToken();
      
        const url = `https://api.hubapi.com/cms/v3/blogs/posts/${id}`;
      
        const headers = {
          'Authorization': `Bearer ${accessToken}`,
          'Content-Type': 'application/json'
        };
      
        const response = await fetch(url, { headers });
      
        if (!response.ok) {
          throw new Error(`Failed to get blog post: ${response.statusText}`);
        }
      
        const data = await response.json();
      
        // Return the response directly to avoid type issues
        return this.formatResponse(data);
      } catch (error) {
        return this.handleApiError(error, 'getBlogPost');
      }
    }

    /**
     * Update blog post properties
     * 
     * @param id - Blog post ID
     * @param properties - Properties to update
     * @returns Updated blog post data
     */
    async updateBlogPost(id: string, properties: Record<string, any>): Promise<any> {
      try {
        // Use fetch directly to update a blog post
        const accessToken = this.getAccessToken();
      
        const url = `https://api.hubapi.com/cms/v3/blogs/posts/${id}`;
      
        const headers = {
          'Authorization': `Bearer ${accessToken}`,
          'Content-Type': 'application/json'
        };
      
        const response = await fetch(url, {
          method: 'PATCH',
          headers,
          body: JSON.stringify(properties)
        });
      
        if (!response.ok) {
          throw new Error(`Failed to update blog post: ${response.statusText}`);
        }
      
        const data = await response.json();
      
        // Return the response directly to avoid type issues
        return this.formatResponse(data);
      } catch (error) {
        return this.handleApiError(error, 'updateBlogPost');
      }
    }

    /**
     * Update blog post draft
     * 
     * @param id - Blog post ID
     * @param properties - Properties to update
     * @returns Updated blog post draft data
     */
    async updateBlogPostDraft(id: string, properties: Record<string, any>): Promise<any> {
      try {
        // Use fetch directly to update a blog post draft
        const accessToken = this.getAccessToken();
      
        const url = `https://api.hubapi.com/cms/v3/blogs/posts/${id}/draft`;
      
        const headers = {
          'Authorization': `Bearer ${accessToken}`,
          'Content-Type': 'application/json'
        };
      
        const response = await fetch(url, {
          method: 'PATCH',
          headers,
          body: JSON.stringify(properties)
        });
      
        if (!response.ok) {
          throw new Error(`Failed to update blog post draft: ${response.statusText}`);
        }
      
        const data = await response.json();
      
        // Return the response directly to avoid type issues
        return this.formatResponse(data);
      } catch (error) {
        return this.handleApiError(error, 'updateBlogPostDraft');
      }
    }



    /**
     * Get recent blog posts
     * 
     * @param limit - Maximum number of results
     * @returns Recent blog posts
     */
    async getRecentBlogPosts(limit: number = 10): Promise<any[]> {
      try {
        // Use fetch directly to get recent blog posts
        const accessToken = this.getAccessToken();
      
        const url = `https://api.hubapi.com/cms/v3/blogs/posts?limit=${limit}&sort=-updatedAt`;
      
        const headers = {
          'Authorization': `Bearer ${accessToken}`,
          'Content-Type': 'application/json'
        };
      
        const response = await fetch(url, { headers });
      
        if (!response.ok) {
          throw new Error(`Failed to get recent blog posts: ${response.statusText}`);
        }
      
        const data = await response.json();
      
        // Return the results directly to avoid type issues
        return this.formatResponse(data.results || []);
      } catch (error) {
        return this.handleApiError(error, 'getRecentBlogPosts');
      }
    }

    /**
     * Get list of blogs
     * 
     * @param limit - Maximum number of results
     * @param offset - Offset for pagination
     * @returns List of blogs
     */
    async getBlogs(limit: number = 20, offset: number = 0): Promise<any[]> {
      try {
        // Get the access token from environment variables
        const accessToken = this.getAccessToken();
      
        // Use the v2 blogs API to get a list of blogs
        const url = `https://api.hubapi.com/content/api/v2/blogs?limit=${limit}&offset=${offset}`;
      
        const headers = {
          'Authorization': `Bearer ${accessToken}`,
          'Content-Type': 'application/json'
        };
      
        const response = await fetch(url, { headers });
      
        if (!response.ok) {
          throw new Error(`Failed to get blogs: ${response.statusText}`);
        }
      
        const data = await response.json();
      
        // Return the blogs array
        return this.formatResponse(data.objects || []);
      } catch (error) {
        return this.handleApiError(error, 'getBlogs');
      }
    }
  };
}
