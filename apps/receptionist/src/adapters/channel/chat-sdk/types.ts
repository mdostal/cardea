// Platform-agnostic types for the Chat SDK boundary (c4-slack-adapter, plan section 4.7).
// Only files under `adapters/channel/chat-sdk/` import `chat` or `@chat-adapter/*`.
import type { Clock } from '@cardea/conversation';
import type { MessageChannelParts, RouteHandlers } from '../../../contracts/index.js';

export type ChatSdkPlatform = 'slack';

export interface ChatSdkTimers {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

/** A raw Slack event envelope delivered over Socket Mode or Events API webhook. */
export interface SlackRawEvent {
  event_id?: string;
  team_id?: string;
  /** Whom the event is delivered to; the bot's own user id is in the entry that is a bot. */
  authorizations?: readonly { user_id?: string; is_bot?: boolean }[];
  event?: {
    type?: string;
    subtype?: string;
    channel?: string;
    channel_type?: string;
    user?: string;
    bot_id?: string;
    app_id?: string;
    text?: string;
    ts?: string;
    thread_ts?: string;
    files?: readonly unknown[];
    message?: {
      user?: string;
      bot_id?: string;
      app_id?: string;
      text?: string;
      ts?: string;
      thread_ts?: string;
      files?: readonly unknown[];
    };
    deleted_ts?: string;
  };
}

/**
 * What carries Slack's events in and Cardea's messages out: Slack itself (`slack-connection.ts`), or the
 * fake harness of the tests, with no network.
 */
export interface SlackTransport {
  /** The bot's own user id and the workspace id, where an event does not say them (the fake's do not). */
  botUserId?(): string;
  teamId?(): string;
  /** Connects in socket mode; invokes `onEvent` for each event and `onClose` when the socket drops. */
  connectSocket?(
    onEvent: (envelope: SlackRawEvent) => Promise<void>,
    onClose: (reason?: string) => void,
    signal: AbortSignal,
  ): Promise<void>;
  /** Posts a text message to a Slack channel or DM and returns the platform message ts. */
  postMessage(channel: string, text: string, threadTs?: string): Promise<{ ts: string }>;
  /** Releases any open connection. Idempotent. */
  disconnect?(): Promise<void>;
}

export interface SlackChatSdkConfig {
  readonly platform: 'slack';
  readonly mode: 'socket' | 'webhook';
  readonly botToken: string;
  readonly appToken?: string;
  readonly signingSecret?: string;
  readonly noticeDestination?: string;
  /** Optional fake transport for offline tests. */
  readonly transport?: SlackTransport;
  /** Where Slack's Web API is: a loopback server in a test. Slack's own address by default. */
  readonly apiUrl?: string;
  /** Clock for webhook timestamp checks and reconnect backoff. */
  readonly clock?: Clock;
  /** Timers for reconnect backoff. */
  readonly timers?: ChatSdkTimers;
  /** Base reconnect delay in ms (default 1000). */
  readonly reconnectBaseMs?: number;
  /** Max reconnect delay in ms (default 30000). */
  readonly reconnectMaxMs?: number;
  /** Called when a non-fatal error occurs (never receives secrets). */
  readonly onError?: (error: unknown) => void;
}

export type ChatSdkChannelOptions = SlackChatSdkConfig;

export interface ChatSdkChannelResult {
  readonly parts: MessageChannelParts;
  /** Present only in webhook mode; undefined in socket mode. */
  readonly routeHandlers?: RouteHandlers;
  /** Current connection state (used by status/tests). */
  status(): 'running' | 'reconnecting' | 'stopped';
}
