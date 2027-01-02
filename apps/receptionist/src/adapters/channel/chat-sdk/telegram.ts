// The Telegram side of the Chat SDK boundary (c4-telegram-adapter, channels plan section 4.7).
//
// The SDK's own adapter long-polls the Bot API, so there is no route and no public address. Cardea uses
// three things of it and nothing else: the polling loop with its growing delay, the Bot API calls, and
// the check of who the bot is. `TelegramPoller` takes each update as the platform sent it, before the
// SDK would make a command, a thread history or a file of it.

import { createMemoryState } from '@chat-adapter/state-memory';
import { TelegramAdapter } from '@chat-adapter/telegram';
import { Chat } from 'chat';
import type { ChannelIdentity } from '../../../contracts/contact.js';
import type { InboundEvent, InboundSink, MessageChannelParts, ThreadRef } from '../../../contracts/index.js';
import { handOver } from '../../../outgoing/permit.js';
import { deliveryError, sanitizeError } from './redact.js';
import type {
  ChatSdkChannelResult,
  ChatSdkTimers,
  TelegramChatSdkConfig,
  TelegramRawEntity,
  TelegramRawMessage,
  TelegramRawUpdate,
  TelegramTransport,
} from './types.js';

/** Telegram's cap on one text message, in UTF-16 units. */
export const TELEGRAM_MAX_TEXT_LENGTH = 4_096;
const API_URL = 'https://api.telegram.org';
/** The update kinds asked for: messages, edits, and a person blocking the bot. */
const ALLOWED_UPDATES = ['message', 'edited_message', 'my_chat_member'];
const POLL_SECONDS = 30;
const CALL_TIMEOUT_MS = 30_000;
const REMEMBERED = 10_000;
/** A post refused for its rate is sent again after the wait the platform names, if that is short. */
const SEND_ATTEMPTS = 3;
const MAX_RATE_WAIT_SECONDS = 30;

/**
 * How a Telegram account is named: the account's number, which never changes and is never given to
 * another person. A handle or a display name is neither, so neither is an identity.
 */
export const TELEGRAM_IDENTITY: ChannelIdentity = Object.freeze({
  kind: 'telegram',
  normalise: (externalId: string) => externalId.replace(/\s+/g, ''),
});

/** Message fields that are something other than text. Their content is never read, only that there is one. */
const NOT_TEXT = [
  'animation',
  'audio',
  'checklist',
  'contact',
  'dice',
  'document',
  'game',
  'invoice',
  'location',
  'paid_media',
  'photo',
  'poll',
  'rich_message',
  'sticker',
  'story',
  'venue',
  'video',
  'video_note',
  'voice',
];

const NOOP_LOGGER = {
  child: () => NOOP_LOGGER,
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
};

interface BotIdentity {
  id: number;
  username?: string;
}

/** A chat, or one topic of a chat that has topics. */
function threadOf(message: TelegramRawMessage): ThreadRef {
  const topic = message.is_topic_message === true ? message.message_thread_id : undefined;
  return { id: topic === undefined ? String(message.chat.id) : `${message.chat.id}/${topic}` };
}

function chatTarget(to: string): { chat_id: string; message_thread_id?: number } {
  const [chat = '', topic] = to.split('/');
  return { chat_id: chat, ...(topic === undefined ? {} : { message_thread_id: Number(topic) }) };
}

function mentions(text: string, entities: readonly TelegramRawEntity[], bot: BotIdentity): boolean {
  const handle = bot.username === undefined ? undefined : `@${bot.username.toLowerCase()}`;
  return entities.some((entity) => {
    if (entity.type === 'text_mention') return entity.user?.id === bot.id;
    const written = text.slice(entity.offset, entity.offset + entity.length).toLowerCase();
    if (handle === undefined) return false;
    return (
      (entity.type === 'mention' && written === handle) || (entity.type === 'bot_command' && written.endsWith(handle))
    );
  });
}

/**
 * What an update means to the conversation, or nothing. The bot's own messages, other bots, channel
 * posts and service messages ("X joined") are dropped here. A display name or handle is never reported.
 */
export function mapTelegramUpdate(update: TelegramRawUpdate, bot: BotIdentity): InboundEvent[] {
  const member = update.my_chat_member;
  if (member !== undefined) {
    // The person blocked the bot: nothing more can be said to them.
    if (member.chat.type !== 'private' || member.new_chat_member.status !== 'kicked') return [];
    return [{ type: 'left', thread: { id: String(member.chat.id) }, author: { id: String(member.from.id) } }];
  }

  const message = update.message ?? update.edited_message;
  const from = message?.from;
  if (message === undefined || from === undefined || from.is_bot === true || from.id === bot.id) return [];
  const text = message.text ?? message.caption ?? '';
  const fields = message as unknown as Record<string, unknown>;
  const attachments = NOT_TEXT.some((name) => fields[name] !== undefined) ? 1 : 0;
  if (text === '' && attachments === 0) return [];

  const thread = threadOf(message);
  const messageRef = String(message.message_id);
  const direct = message.chat.type === 'private';
  const written: InboundEvent = {
    type: 'message',
    thread,
    author: { id: String(from.id) },
    text,
    messageRef,
    direct,
    ...(direct ? {} : { mention: mentions(text, message.entities ?? message.caption_entities ?? [], bot) }),
    attachments,
  };
  if (update.edited_message === undefined) return [written];
  // An edit's new text follows it as the same message again, and replaces it while it is unanswered.
  return direct ? [{ type: 'edited', thread, messageRef }, written] : [];
}

/** Remembers the last `REMEMBERED` keys; true when a key is new. */
function remembering() {
  const keys = new Set<string>();
  return {
    has: (key: string) => keys.has(key),
    add(key: string): boolean {
      if (keys.has(key)) return false;
      keys.add(key);
      if (keys.size > REMEMBERED) keys.delete(keys.values().next().value as string);
      return true;
    },
  };
}

interface ClientHooks {
  readonly transport?: TelegramTransport;
  readonly timers: ChatSdkTimers;
  /** Aborted when the channel stops: no call outlives it. */
  readonly stopped: AbortSignal;
}

interface PollerHooks extends ClientHooks {
  onConnected(): void;
  onDropped(error: unknown): void;
  onUpdate(update: TelegramRawUpdate, bot: BotIdentity): Promise<void>;
}

/** The SDK's adapter as a plain Bot API client, over the fake transport when there is one. */
class TelegramClient extends TelegramAdapter {
  readonly #hooks: ClientHooks;

  constructor(botToken: string, hooks: ClientHooks, retryDelayMs = 1_000) {
    super({
      botToken,
      // Everything the SDK would otherwise read from TELEGRAM_* variables is said here.
      apiUrl: API_URL,
      allowedUserIds: [],
      mentionOnReply: false,
      mode: 'polling',
      persistThreadHistory: false,
      longPolling: { allowedUpdates: ALLOWED_UPDATES, deleteWebhook: false, timeout: POLL_SECONDS, retryDelayMs },
      logger: NOOP_LOGGER,
    });
    this.#hooks = hooks;
  }

  call<T>(method: string, payload: Record<string, unknown> = {}, signal?: AbortSignal, timeoutMs = CALL_TIMEOUT_MS) {
    const { transport, stopped } = this.#hooks;
    const until = signal === undefined ? stopped : AbortSignal.any([stopped, signal]);
    if (transport !== undefined) return transport.call(method, payload, until) as Promise<T>;
    return super.telegramFetch<T>(method, payload, { signal: until, timeoutMs });
  }

  /** Posts text exactly as it is: no markup is read from it and no link in it is previewed. */
  async post(to: string, text: string): Promise<string> {
    for (let attempt = 1; ; attempt += 1) {
      try {
        const sent = await this.call<{ message_id: number }>('sendMessage', {
          ...chatTarget(to),
          text,
          link_preview_options: { is_disabled: true },
        });
        return String(sent.message_id);
      } catch (error) {
        const wait = (error as { retryAfter?: unknown } | null)?.retryAfter;
        if (typeof wait !== 'number' || wait > MAX_RATE_WAIT_SECONDS || attempt >= SEND_ATTEMPTS) throw error;
        await this.sleep(wait * 1_000, this.#hooks.stopped);
        if (this.#hooks.stopped.aborted) throw error;
      }
    }
  }

  protected override sleep(delayMs: number, signal?: AbortSignal): Promise<void> {
    const { timers } = this.#hooks;
    if (delayMs <= 0 || signal?.aborted) return Promise.resolve();
    return new Promise((resolve) => {
      const done = () => {
        timers.clearTimeout(handle);
        signal?.removeEventListener('abort', done);
        resolve();
      };
      const handle = timers.setTimeout(done, delayMs);
      signal?.addEventListener('abort', done, { once: true });
    });
  }
}

/** The SDK's polling loop, reporting every update and every drop of the connection. */
class TelegramPoller extends TelegramClient {
  readonly #hooks: PollerHooks;
  #bot: BotIdentity | undefined;
  #webhookCleared = false;
  #connected = false;

  constructor(botToken: string, hooks: PollerHooks, retryDelayMs?: number) {
    super(botToken, hooks, retryDelayMs);
    this.#hooks = hooks;
  }

  protected override async telegramFetch<T>(
    method: string,
    payload?: Record<string, unknown> | FormData,
    request?: { signal?: AbortSignal; timeoutMs?: number },
  ): Promise<T> {
    const fields = (payload ?? {}) as Record<string, unknown>;
    try {
      if (method !== 'getUpdates') {
        const result = await this.call<T>(method, fields, request?.signal, request?.timeoutMs);
        if (method === 'getMe') this.#bot = result as BotIdentity;
        return result;
      }
      // A bot whose updates once went to a web address sends none here until that is undone.
      if (!this.#webhookCleared) {
        await this.call('deleteWebhook', { drop_pending_updates: false }, request?.signal);
        this.#webhookCleared = true;
      }
      // The first poll after a drop does not wait for a message, so it says at once whether it got through.
      const poll = this.#connected ? fields : { ...fields, timeout: 0 };
      const updates = await this.call<T>(method, poll, request?.signal, request?.timeoutMs);
      this.#connected = true;
      this.#hooks.onConnected();
      return updates;
    } catch (error) {
      if (!this.#hooks.stopped.aborted && !request?.signal?.aborted) {
        this.#connected = false;
        this.#hooks.onDropped(error);
      }
      throw error;
    }
  }

  protected override processUpdate(update: { update_id: number }): Promise<void>[] {
    return this.#bot === undefined ? [] : [this.#hooks.onUpdate(update as TelegramRawUpdate, this.#bot)];
  }
}

/**
 * Asks Telegram who the bot of this token is: one read-only call (`getMe`) through the client the channel
 * itself uses, so this file is the one place that knows where Telegram is. Setup's key check calls it. A
 * refusal or a failed connection is thrown as the SDK names it, with the token taken out of the message.
 */
export async function telegramBotOf(
  botToken: string,
  opts: { transport?: TelegramTransport; timeoutMs?: number } = {},
): Promise<{ id: number; username?: string }> {
  const timers: ChatSdkTimers = {
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  };
  const stop = new AbortController();
  const transport = opts.transport === undefined ? {} : { transport: opts.transport };
  const client = new TelegramClient(botToken, { ...transport, timers, stopped: stop.signal });
  try {
    return await client.call<BotIdentity>('getMe', {}, undefined, opts.timeoutMs);
  } catch (error) {
    throw sanitizeError(error, [botToken, botToken.split(':')[1]]);
  } finally {
    stop.abort();
  }
}

/** Builds the `MessageChannelParts` of `channel.telegram`. */
export function createTelegramBoundaryChannel(options: TelegramChatSdkConfig): ChatSdkChannelResult {
  // The second half of the token is the secret one, so it is taken out on its own too.
  const secrets = [options.botToken, options.botToken.split(':')[1], options.noticeDestination];
  const timers: ChatSdkTimers = options.timers ?? {
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  };
  const disposal = new AbortController();
  const seenUpdates = remembering();
  const takenMessages = remembering();
  const albums = new Map<string, { attachments: number; text: string }>();
  let state: 'running' | 'reconnecting' | 'stopped' = 'stopped';

  const transport = options.transport === undefined ? {} : { transport: options.transport };
  const sender = new TelegramClient(options.botToken, { ...transport, timers, stopped: disposal.signal });

  const post = async (to: string, text: string): Promise<string> => {
    try {
      return await sender.post(to, text);
    } catch (error) {
      throw deliveryError(error, secrets);
    }
  };

  /**
   * Several files sent together arrive as one message each, which the SDK holds until all are there and
   * reports at once. They are one thing the person said: the first stands for all of them.
   */
  async function album(update: TelegramRawUpdate, event: InboundEvent): Promise<InboundEvent | undefined> {
    const group = update.message?.media_group_id;
    if (group === undefined || event.type !== 'message') return event;
    const key = `${event.thread.id} ${group}`;
    const open = albums.get(key);
    if (open !== undefined) {
      open.attachments += event.attachments;
      open.text ||= event.text;
      return undefined;
    }
    const first = { attachments: event.attachments, text: event.text };
    albums.set(key, first);
    await Promise.resolve();
    albums.delete(key);
    return { ...event, ...first };
  }

  async function take(update: TelegramRawUpdate, bot: BotIdentity, sink: InboundSink): Promise<void> {
    if (!seenUpdates.add(String(update.update_id))) return;
    let events = mapTelegramUpdate(update, bot);
    if (update.message?.media_group_id !== undefined) {
      events = (await Promise.all(events.map((event) => album(update, event)))).filter((event) => event !== undefined);
    }
    // An edit of a message from before this process started changes nothing; it is not a new message.
    events = events.filter((event) => {
      if (event.type !== 'message') return true;
      const key = `${event.thread.id} ${event.messageRef}`;
      return update.edited_message === undefined ? takenMessages.add(key) : takenMessages.has(key);
    });
    // Handed over together, so they keep their order. The runner reports its own failures; an update it
    // failed on is not asked for again.
    await Promise.allSettled(events.map((event) => sink(event)));
  }

  const parts: MessageChannelParts = {
    traits: { kind: 'message', features: ['text', 'threads', 'edits', 'progress'] },
    identity: { kind: TELEGRAM_IDENTITY.kind, assurance: 'carrier_attested', selfPairing: true },
    limits: { maxTextLength: TELEGRAM_MAX_TEXT_LENGTH },

    async listen(sink, signal) {
      const stopped = AbortSignal.any([signal, disposal.signal]);
      if (stopped.aborted) return;
      const end = new Promise<void>((resolve) => stopped.addEventListener('abort', () => resolve(), { once: true }));
      state = 'reconnecting';
      const poller = new TelegramPoller(
        options.botToken,
        {
          ...transport,
          timers,
          stopped,
          onConnected: () => {
            if (!stopped.aborted) state = 'running';
          },
          onDropped: (error) => {
            state = 'reconnecting';
            options.onError?.(sanitizeError(error, secrets));
          },
          onUpdate: async (update, bot) => {
            if (!stopped.aborted) await take(update, bot, sink);
          },
        },
        options.reconnectBaseMs,
      );
      const chat = new Chat({
        userName: 'cardea',
        adapters: { telegram: poller },
        state: createMemoryState(),
        logger: NOOP_LOGGER,
      });
      // Returns once the loop runs; a platform that cannot be reached is the loop's to retry.
      const started = chat.initialize();
      try {
        await Promise.race([started, end]);
        await end;
      } catch (error) {
        throw sanitizeError(error, secrets);
      } finally {
        state = 'stopped';
        // Not waited for: every call the loop has open was aborted with `stopped`.
        void started.then(() => chat.shutdown()).catch(() => {});
      }
    },

    async deliver(to, text, permit) {
      await handOver(permit, { thread: to.id, text });
      return { messageRef: await post(to.id, text) };
    },

    async progress(to, on) {
      // Telegram clears it when the reply arrives. A reply never waits for it, and nobody misses one.
      if (on) void sender.call('sendChatAction', { ...chatTarget(to.id), action: 'typing' }).catch(() => {});
    },

    ...(options.noticeDestination === undefined
      ? {}
      : {
          async notify(notice: { text: string }) {
            await post(options.noticeDestination as string, notice.text);
          },
        }),

    async dispose() {
      state = 'stopped';
      disposal.abort();
    },
  };

  return { parts, status: () => state };
}
