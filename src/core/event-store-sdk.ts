/**
 * Location: src/core/event-store-sdk.ts
 *
 * Enhanced event store for MCP SDK HTTP transport resumability.
 * Stores JSON-RPC events per stream with automatic cleanup of old events
 * and configurable retention. Used by the SDK-based HTTP server
 * (src/http-server-sdk.ts) to support SSE event replay.
 */

import { JSONRPCMessage } from '@modelcontextprotocol/sdk/types.js';

export class EnhancedEventStore {
  private events: Map<string, { eventId: string; message: JSONRPCMessage; timestamp: number }[]> = new Map();
  private eventCounter = 0;
  private readonly MAX_EVENTS_PER_STREAM = 1000;
  private readonly EVENT_RETENTION_MS = 30 * 60 * 1000; // 30 minutes

  async storeEvent(streamId: string, message: JSONRPCMessage): Promise<string> {
    const eventId = `event_${++this.eventCounter}`;
    const timestamp = Date.now();

    if (!this.events.has(streamId)) {
      this.events.set(streamId, []);
    }

    const streamEvents = this.events.get(streamId)!;
    streamEvents.push({ eventId, message, timestamp });

    // Clean up old events to prevent memory leaks
    this.cleanupOldEvents(streamId);

    return eventId;
  }

  async replayEventsAfter(lastEventId: string, { send }: {
    send: (eventId: string, message: JSONRPCMessage) => Promise<void>
  }): Promise<string> {
    const streamId = 'default';
    const events = this.events.get(streamId) || [];

    let startIndex = 0;
    if (lastEventId) {
      startIndex = events.findIndex(e => e.eventId === lastEventId) + 1;
    }

    for (let i = startIndex; i < events.length; i++) {
      const event = events[i];
      await send(event.eventId, event.message);
    }

    return streamId;
  }

  private cleanupOldEvents(streamId: string): void {
    const events = this.events.get(streamId);
    if (!events) return;

    const now = Date.now();
    const cutoffTime = now - this.EVENT_RETENTION_MS;

    // Remove events older than retention period
    const filteredEvents = events.filter(event => event.timestamp > cutoffTime);

    // Limit the number of events per stream
    if (filteredEvents.length > this.MAX_EVENTS_PER_STREAM) {
      filteredEvents.splice(0, filteredEvents.length - this.MAX_EVENTS_PER_STREAM);
    }

    this.events.set(streamId, filteredEvents);
  }

  // Cleanup method for specific stream
  cleanupStream(streamId: string): void {
    this.events.delete(streamId);
  }

  // Clear all events across all streams
  cleanup(): void {
    this.events.clear();
  }

  // Get stream statistics
  getStats(): { streams: number; totalEvents: number } {
    let totalEvents = 0;
    for (const events of this.events.values()) {
      totalEvents += events.length;
    }
    return {
      streams: this.events.size,
      totalEvents
    };
  }
}
