// The Discord side of the Chat SDK boundary (c4-discord-adapter, channels plan section 4.7): what an
// event means to the conversation, and the loop that keeps one outbound gateway connection open. There
// is no route and no public address.

import type { ChannelIdentity } from '../../../contracts/contact.js';
import type { InboundEvent, InboundSink, MessageChannelParts } from '../../../contracts/index.js';
import { handOver } from '../../../outgoing/permit.js';
import { createDiscordConnection } from './discord-connection.js';
import { deliveryError, sanitizeError } from './redact.js';
import type { ChatSdkChannelResult, ChatSdkTimers, DiscordChatSdkConfig, DiscordRawEvent } from './types.js';

/** Discord's cap on one text message. */
export const DISCORD_MAX_TEXT_LENGTH = 2_000;
/**
 * The smallest set of gateway intents that delivers direct messages and a mention of the bot in a
 * server. Neither is privileged, so what people write to each other in a server never arrives.
 */
export const DISCORD_GATEWAY_INTENTS = Object.freeze(['DirectMessages', 'GuildMessages'] as const);
const REMEMBERED = 10_000;

/**
 * How a Discord account is named: the account's number, which never changes. A handle or a display name
 * is the person's own text and is never an identity.
 */
export const DISCORD_IDENTITY: ChannelIdentity = Object.freeze({
  kind: 'discord',
  normalise: (externalId: string) => externalId.replace(/\s+/g, ''),
});

/** What an event means to the conversation, or nothing. The bot's own messages and other bots are dropped here. */
export function mapDiscordEvent(event: DiscordRawEvent, botUserId: string): InboundEvent[] {
  const { id: messageRef, channelId, author } = event;
  if (!channelId || !messageRef) return [];
  const thread = { id: channelId };
  if (event.type === 'MESSAGE_DELETE') return [{ type: 'deleted', thread, messageRef }];
  if (author === undefined || author.bot || author.id === botUserId) return [];

  const text = event.content ?? '';
  const direct = event.channelType === 'dm' || (!event.guildId && event.channelType !== 'group_dm');
  const mention = event.mentionsBot === true || text.includes(`<@${botUserId}>`) || text.includes(`<@!${botUserId}>`);
  const written: InboundEvent = {
    type: 'message',
    thread,
    author: { id: DISCORD_IDENTITY.normalise(author.id) },
    text,
    messageRef,
    direct,
    ...(direct ? {} : { mention }),
    attachments: event.attachments?.length ?? 0,
  };
  if (event.type === 'MESSAGE_CREATE') return [written];
  // An edit's new text follows it as the same message again, and replaces it while it is unanswered.
  return direct ? [{ type: 'edited', thread, messageRef }, written] : [];
}

/** Builds the `MessageChannelParts` of `channel.discord`. */
export function createDiscordBoundaryChannel(options: DiscordChatSdkConfig): ChatSdkChannelResult {
  const secrets = [options.botToken, options.noticeDestination];
  const timers: ChatSdkTimers = options.timers ?? {
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  };
  const baseMs = options.reconnectBaseMs ?? 1_000;
  const maxMs = options.reconnectMaxMs ?? 30_000;
  const now = () => options.clock?.now() ?? Date.now();
  const transport =
    options.transport ??
    createDiscordConnection({
      botToken: options.botToken,
      ...(options.apiUrl === undefined ? {} : { apiUrl: options.apiUrl }),
    });
  const disposal = new AbortController();
  /** The messages taken, so that one sent again after a reconnect is not a second message. */
  const taken = new Set<string>();
  let state: 'running' | 'reconnecting' | 'stopped' = 'stopped';

  const report = (error: unknown) => options.onError?.(sanitizeError(error, secrets));

  const post = async (to: string, text: string): Promise<string> => {
    try {
      return (await transport.postMessage(to, text)).id;
    } catch (error) {
      throw deliveryError(error, secrets);
    }
  };

  async function take(event: DiscordRawEvent, sink: InboundSink): Promise<void> {
    const key = `${event.channelId} ${event.id}`;
    if (event.type === 'MESSAGE_CREATE') {
      if (taken.has(key)) return;
      taken.add(key);
      if (taken.size > REMEMBERED) taken.delete(taken.values().next().value as string);
      // An edit of a message from before this process started changes nothing; it is not a new message.
    } else if (!taken.has(key)) return;
    // Handed over together, so they keep their order. The runner reports its own failures.
    await Promise.allSettled(mapDiscordEvent(event, transport.botUserId()).map((mapped) => sink(mapped)));
  }

  const pause = (ms: number, stopped: AbortSignal) =>
    new Promise<void>((resolve) => {
      const done = () => {
        timers.clearTimeout(handle);
        stopped.removeEventListener('abort', done);
        resolve();
      };
      const handle = timers.setTimeout(done, ms);
      stopped.addEventListener('abort', done, { once: true });
      if (stopped.aborted) done();
    });

  const parts: MessageChannelParts = {
    traits: { kind: 'message', features: ['text', 'threads', 'edits'] },
    identity: { kind: DISCORD_IDENTITY.kind, assurance: 'carrier_attested', selfPairing: true },
    limits: { maxTextLength: DISCORD_MAX_TEXT_LENGTH },

    async listen(sink, signal) {
      const stopped = AbortSignal.any([signal, disposal.signal]);
      const end = new Promise<void>((resolve) => stopped.addEventListener('abort', () => resolve(), { once: true }));
      let attempt = 0;
      if (!stopped.aborted) state = 'reconnecting';
      while (!stopped.aborted) {
        let closed = () => {};
        const dropped = new Promise<void>((resolve) => {
          closed = resolve;
        });
        let since: number | undefined;
        try {
          const onEvent = async (event: DiscordRawEvent) => {
            if (stopped.aborted) return;
            attempt = 0;
            await take(event, sink);
          };
          await Promise.race([transport.connectGateway(DISCORD_GATEWAY_INTENTS, onEvent, closed, stopped), end]);
          if (stopped.aborted) break;
          since = now();
          state = 'running';
          await Promise.race([dropped, end]);
        } catch (error) {
          if (!stopped.aborted) report(error);
        }
        if (stopped.aborted) break;
        state = 'reconnecting';
        // A connection that held is not one of a row of failures, even when nobody wrote meanwhile.
        if (since !== undefined && now() - since > maxMs) attempt = 0;
        await pause(Math.min(baseMs * 2 ** attempt, maxMs), stopped);
        attempt += 1;
      }
      state = 'stopped';
    },

    async deliver(to, text, permit) {
      await handOver(permit, { thread: to.id, text });
      return { messageRef: await post(to.id, text) };
    },

    ...(options.noticeDestination === undefined
      ? {}
      : {
          async notify(notice: { text: string }) {
            await post(options.noticeDestination as string, notice.text);
          },
        }),

    async dispose() {
      if (disposal.signal.aborted) return;
      state = 'stopped';
      disposal.abort();
      await transport.disconnect?.();
    },
  };

  return { parts, status: () => state };
}
