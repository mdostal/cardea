// Platform-agnostic types for the Chat SDK boundary (c4-slack-adapter, plan section 4.7).
// Only files under `adapters/channel/chat-sdk/` import `chat` or `@chat-adapter/*`.
import type { Clock } from '@cardea/conversation';
import type { MessageChannelParts, RouteHandlers } from '../../../contracts/index.js';

export type ChatSdkPlatform = 'slack' | 'discord';

export interface ChatSdkTimers {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

/** A raw Slack event envelope delivered over Socket Mode or Events API webhook. */
export interface SlackRawEvent {
  event_id?: string;
  team_id?: string;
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
 * Injectable transport for Slack, used by the fake Slack harness in tests so zero network calls
 * occur. In production, the boundary uses `@chat-adapter/slack` (Socket Mode or Web API).
 */
export interface SlackTransport {
  /** The bot's own user id, used to drop own messages. */
  botUserId(): string;
  /** The workspace (team) id, used to derive the normalised external author id. */
  teamId(): string;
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

/** A raw Discord gateway event envelope delivered over the outbound gateway connection. */
export interface DiscordRawEvent {
  type: 'MESSAGE_CREATE' | 'MESSAGE_UPDATE' | 'MESSAGE_DELETE';
  id: string;
  channelId: string;
  /** Absent or undefined for direct messages; present for guild/group channels. */
  guildId?: string;
  channelType?: 'dm' | 'guild' | 'group_dm';
  author?: {
    id: string;
    bot?: boolean;
    displayName?: string;
    username?: string;
  };
  content?: string;
  mentionsBot?: boolean;
  attachments?: readonly unknown[];
}

/**
 * Injectable transport for Discord, used by the fake Discord harness in tests so zero network calls
 * occur. In production, the boundary uses `@chat-adapter/discord` over the outbound gateway.
 */
export interface DiscordTransport {
  /** The bot's own Discord user id, used to drop own messages. */
  botUserId(): string;
  /** Connects to the Discord gateway with the requested intents; invokes `onEvent` and `onClose`. */
  connectGateway(
    intents: readonly string[],
    onEvent: (event: DiscordRawEvent) => Promise<void>,
    onClose: (reason?: string) => void,
    signal: AbortSignal,
  ): Promise<void>;
  /** Posts a text message to a Discord DM or channel and returns the platform message id. */
  postMessage(channelId: string, text: string): Promise<{ id: string }>;
  /** Releases any open gateway connection. Idempotent. */
  disconnect?(): Promise<void>;
}

export interface DiscordChatSdkConfig {
  readonly platform: 'discord';
  readonly botToken: string;
  readonly noticeDestination?: string;
  /** Optional fake transport for offline tests. */
  readonly transport?: DiscordTransport;
  /** Clock for reconnect backoff. */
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

export type ChatSdkChannelOptions = SlackChatSdkConfig | DiscordChatSdkConfig;

export interface ChatSdkChannelResult {
  readonly parts: MessageChannelParts;
  /** Present only in webhook mode; undefined in socket mode. */
  readonly routeHandlers?: RouteHandlers;
  /** Current connection state (used by status/tests). */
  status(): 'running' | 'reconnecting' | 'stopped';
}
