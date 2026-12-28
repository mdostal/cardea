// Platform-agnostic types for the Chat SDK boundary (c4-slack-adapter, plan section 4.7).
// Only files under `adapters/channel/chat-sdk/` import `chat` or `@chat-adapter/*`.
import type { Clock } from '@cardea/conversation';
import type { MessageChannelParts, RouteHandlers } from '../../../contracts/index.js';

export type ChatSdkPlatform = 'slack' | 'telegram' | 'discord';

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
  /** Opens (or finds) the bot's direct message with one Slack user and returns its id (s18-private-notes). */
  openDm?(userId: string): Promise<{ channel: string }>;
  /** What kind of conversation an id names, and for a direct message, the one user in it. */
  conversationInfo?(channel: string): Promise<SlackConversationInfo>;
  /** Releases any open connection. Idempotent. */
  disconnect?(): Promise<void>;
}

/** A Slack conversation as `conversations.info` describes it: only what deciding a note's destination needs. */
export interface SlackConversationInfo {
  readonly isIm: boolean;
  readonly isMpim: boolean;
  readonly isChannel: boolean;
  /** The other person in a direct message. */
  readonly user?: string;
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
  /**
   * Reads a message before the conversation does (s18-operator-replies): true when it was the operator's private
   * reply to the internal assistant, so the conversation never answers it. `user` and `channel` are Slack's ids.
   */
  readonly operatorReply?: (message: SlackOperatorMessage) => Promise<boolean>;
}

/** One person's Slack message, as the internal assistant's replies read it. The text is the sender's own. */
export interface SlackOperatorMessage {
  user: string;
  channel: string;
  /** A direct message with the receptionist. */
  direct: boolean;
  text: string;
}

/** A Telegram account as the Bot API sends it. The names are the person's own text: never identity. */
export interface TelegramRawUser {
  id: number;
  is_bot?: boolean;
  first_name?: string;
  last_name?: string;
  username?: string;
}

export interface TelegramRawChat {
  id: number;
  type: string;
}

export interface TelegramRawEntity {
  type: string;
  offset: number;
  length: number;
  user?: TelegramRawUser;
}

/** The parts of a Bot API message this channel reads. A file's own fields are never read. */
export interface TelegramRawMessage {
  message_id: number;
  chat: TelegramRawChat;
  from?: TelegramRawUser;
  text?: string;
  caption?: string;
  entities?: readonly TelegramRawEntity[];
  caption_entities?: readonly TelegramRawEntity[];
  media_group_id?: string;
  message_thread_id?: number;
  is_topic_message?: boolean;
}

/** One update of the Bot API, of the kinds this channel asks for. */
export interface TelegramRawUpdate {
  update_id: number;
  message?: TelegramRawMessage;
  edited_message?: TelegramRawMessage;
  my_chat_member?: {
    chat: TelegramRawChat;
    from: TelegramRawUser;
    new_chat_member: { status: string };
  };
}

/**
 * Where the Bot API calls go. The fake in the tests answers them with no network; everything above it,
 * the SDK's own polling loop included, is what runs against the platform.
 */
export interface TelegramTransport {
  call(method: string, payload: Readonly<Record<string, unknown>>, signal?: AbortSignal): Promise<unknown>;
}

export interface TelegramChatSdkConfig {
  readonly platform: 'telegram';
  readonly botToken: string;
  /** The chat operator notices go to: one in which the operator has started the bot. */
  readonly noticeDestination?: string;
  /** Optional fake transport for offline tests. */
  readonly transport?: TelegramTransport;
  /** Timers for the polling backoff and for waiting out a rate limit. */
  readonly timers?: ChatSdkTimers;
  /** First delay after a failed poll in ms (default 1000); it doubles up to 30 seconds. */
  readonly reconnectBaseMs?: number;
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
 * One outbound connection to Discord. `discord-connection.ts` is the real one; the fake in the tests
 * answers with no network.
 */
export interface DiscordTransport {
  /** The bot's own Discord user id, used to drop own messages. */
  botUserId(): string;
  /**
   * Resolves once the gateway is ready to deliver, and rejects when it refuses. After that `onClose` is
   * called once when the connection ends, unless it was `signal` that ended it.
   */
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
  /** Where the HTTP API is, for a test on loopback; Discord's own address when absent. */
  readonly apiUrl?: string;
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

export type ChatSdkChannelOptions = SlackChatSdkConfig | TelegramChatSdkConfig | DiscordChatSdkConfig;

export interface ChatSdkChannelResult {
  readonly parts: MessageChannelParts;
  /** Present only in webhook mode; undefined in socket mode. */
  readonly routeHandlers?: RouteHandlers;
  /** Current connection state (used by status/tests). */
  status(): 'running' | 'reconnecting' | 'stopped';
}
