/**
 * Location: src/core/session-manager-sdk.ts
 *
 * Session manager for the SDK-based MCP HTTP server. Tracks per-session
 * transport, McpServer, and EventStore instances. Handles heartbeat keep-alive,
 * stale-session cleanup, and graceful shutdown.
 *
 * Used by src/http-server-sdk.ts as the central session registry.
 */

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { createLogger } from '../utils/logger.js';
import { EnhancedEventStore } from './event-store-sdk.js';

const logger = createLogger({
  level: process.env.LOG_LEVEL || 'info',
  environment: process.env.NODE_ENV || 'development',
  serviceName: 'hubspot-mcp-sdk',
  version: '0.1.0'
});

export interface SessionInfo {
  transport: StreamableHTTPServerTransport;
  mcpServer: McpServer;
  eventStore: EnhancedEventStore;
  createdAt: number;
  lastActivity: number;
  status: 'initializing' | 'active' | 'closing' | 'closed';
  heartbeatInterval?: NodeJS.Timeout;
}

export class SessionManager {
  private sessions: Map<string, SessionInfo> = new Map();
  private readonly SESSION_TIMEOUT_MS = 10 * 60 * 1000; // 10 minutes
  private readonly HEARTBEAT_INTERVAL_MS = 30 * 1000; // 30 seconds
  private cleanupInterval: NodeJS.Timeout;
  // Re-entrancy guard: prevents a slow cleanup pass from overlapping the next
  // 60s tick (Change 4 / H3 — see mcp-log-flood-fix-design.md §7).
  private cleanupRunning = false;

  constructor() {
    // Start periodic cleanup of stale sessions
    this.cleanupInterval = setInterval(() => {
      void this.cleanupStaleSessions().catch((error) => logger.error({ err: error }, 'cleanupStaleSessions tick failed'));
    }, 60 * 1000); // Check every minute
  }

  createSession(sessionId: string, transport: StreamableHTTPServerTransport, mcpServer: McpServer, eventStore: EnhancedEventStore): void {
    const now = Date.now();

    // Clean up existing session if it exists
    if (this.sessions.has(sessionId)) {
      logger.warn({ sessionId }, 'Replacing existing session');
      void this.closeSession(sessionId).catch((error) => logger.error({ err: error, sessionId }, 'closeSession (replace existing) failed'));
    }

    const sessionInfo: SessionInfo = {
      transport,
      mcpServer,
      eventStore,
      createdAt: now,
      lastActivity: now,
      status: 'initializing'
    };

    // Setup heartbeat
    sessionInfo.heartbeatInterval = setInterval(() => {
      this.sendHeartbeat(sessionId);
    }, this.HEARTBEAT_INTERVAL_MS);

    this.sessions.set(sessionId, sessionInfo);
    logger.debug({ sessionId, totalSessions: this.sessions.size }, 'Session created');
  }

  getSession(sessionId: string): SessionInfo | undefined {
    const session = this.sessions.get(sessionId);
    if (session && session.status !== 'closed') {
      session.lastActivity = Date.now();
      return session;
    }
    return undefined;
  }

  updateSessionStatus(sessionId: string, status: SessionInfo['status']): void {
    const session = this.sessions.get(sessionId);
    if (session) {
      session.status = status;
      session.lastActivity = Date.now();
      logger.debug({ sessionId, status }, 'Session status updated');
    }
  }

  async closeSession(sessionId: string): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (!session) return;

    logger.debug({ sessionId }, 'Closing session');

    try {
      // Clear heartbeat
      if (session.heartbeatInterval) {
        clearInterval(session.heartbeatInterval);
      }

      // Clean up event store — clear all stored events for this session
      session.eventStore.cleanupStream(sessionId);
      session.eventStore.cleanup();

      // Close per-session McpServer
      try {
        await session.mcpServer.close?.();
      } catch (mcpError) {
        logger.debug({ mcpError, sessionId }, 'Error closing session McpServer (non-fatal)');
      }

      // Close transport
      session.transport.close?.();

      // Update status
      session.status = 'closed';
    } catch (error) {
      logger.error({ err: error, sessionId }, 'Error during session cleanup');
    } finally {
      this.sessions.delete(sessionId);
      logger.debug({ sessionId, remainingSessions: this.sessions.size }, 'Session closed and removed');
    }
  }

  private async sendHeartbeat(sessionId: string): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (!session || session.status !== 'active') {
      return;
    }

    try {
      // Simple heartbeat - could be enhanced with ping/pong mechanism
      logger.debug({ sessionId }, 'Heartbeat sent');
      // NOTE: Do NOT update session.lastActivity here — it's already updated
      // in getSession() on every real request. Updating it here prevents
      // stale session cleanup (zombie sessions never expire).
    } catch (error) {
      logger.error({ err: error, sessionId }, 'Heartbeat failed, marking session for cleanup');
      session.status = 'closing';
    }
  }

  async cleanupStaleSessions(): Promise<void> {
    // Re-entrancy guard (Change 4 / H3): if a previous pass is still closing
    // sessions when the next 60s tick fires, skip — otherwise overlapping ticks
    // could both enumerate and both closeSession the same stale set.
    if (this.cleanupRunning) {
      return;
    }
    this.cleanupRunning = true;

    try {
      const now = Date.now();
      const staleSessions: string[] = [];

      for (const [sessionId, session] of this.sessions.entries()) {
        const inactiveTime = now - session.lastActivity;

        if (inactiveTime > this.SESSION_TIMEOUT_MS || session.status === 'closing') {
          staleSessions.push(sessionId);
        }
      }

      if (staleSessions.length > 0) {
        logger.info({ count: staleSessions.length, sessions: staleSessions }, 'Cleaning up stale sessions');

        for (const sessionId of staleSessions) {
          await this.closeSession(sessionId);
        }
      }
    } finally {
      this.cleanupRunning = false;
    }
  }

  getSessionCount(): number {
    return this.sessions.size;
  }

  getStats(): { active: number; total: number; avgAge: number } {
    const now = Date.now();
    let totalAge = 0;
    let activeCount = 0;

    for (const session of this.sessions.values()) {
      if (session.status === 'active') {
        activeCount++;
      }
      totalAge += now - session.createdAt;
    }

    return {
      active: activeCount,
      total: this.sessions.size,
      avgAge: this.sessions.size > 0 ? totalAge / this.sessions.size : 0
    };
  }

  shutdown(): void {
    logger.info('Shutting down session manager');

    // Clear cleanup interval
    if (this.cleanupInterval) {
      clearInterval(this.cleanupInterval);
    }

    // Close all sessions
    const sessionIds = Array.from(this.sessions.keys());
    for (const sessionId of sessionIds) {
      void this.closeSession(sessionId).catch((error) => logger.error({ err: error, sessionId }, 'closeSession (manager shutdown) failed'));
    }
  }
}
