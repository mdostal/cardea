// The single Chat SDK boundary (c4-slack-adapter, D33, plan section 4.7).
// This directory is the ONLY place in Cardea that imports `chat` or `@chat-adapter/*`.
// It exposes `createChatSdkChannel` which builds `MessageChannelParts` (and optional webhook
// `routeHandlers`) from a platform name, settings and secrets, and maps SDK/platform events to
// Cardea's `InboundEvent`.

import type { ChannelIdentity } from '../../../contracts/contact.js';
import type {
  InboundEvent,
  InboundSink,
  MessageChannelParts,
  PublicRequest,
  PublicResponse,
  RouteHandlers,
} from '../../../contracts/index.js';
import { handOver } from '../../../outgoing/permit.js';
import { verifySlackSignature } from '../slack/signature.js';
import { createDiscordBoundaryChannel } from './discord.js';
import { deliveryError, sanitizeError } from './redact.js';
import { createSlackConnection } from './slack-connection.js';
import { createTelegramBoundaryChannel } from './telegram.js';
import type {
  ChatSdkChannelOptions,
  ChatSdkChannelResult,
  SlackChatSdkConfig,
  SlackRawEvent,
  SlackTransport,
} from './types.js';

export {
  DISCORD_GATEWAY_INTENTS,
  DISCORD_IDENTITY,
  DISCORD_MAX_TEXT_LENGTH,
  mapDiscordEvent,
} from './discord.js';
export { redactSecrets } from './redact.js';
export { createSlackConnection } from './slack-connection.js';
export { TELEGRAM_IDENTITY, TELEGRAM_MAX_TEXT_LENGTH, telegramBotOf } from './telegram.js';

export type {
  ChatSdkChannelOptions,
  ChatSdkChannelResult,
  ChatSdkPlatform,
  ChatSdkTimers,
  DiscordChatSdkConfig,
  DiscordRawEvent,
  DiscordTransport,
  SlackChatSdkConfig,
  SlackConversationInfo,
  SlackRawEvent,
  SlackTransport,
  TelegramChatSdkConfig,
  TelegramRawUpdate,
  TelegramTransport,
} from './types.js';

/** Slack's per-message text cap (safe plain-text limit). */
const SLACK_MAX_TEXT_LENGTH = 4_000;
/** Max remembered event ids for webhook/socket deduplication. */
const DEDUP_MAX = 10_000;
/** Webhook timestamp replay window in seconds (5 minutes). */
const SIGNATURE_WINDOW_SECONDS = 300;

/** Normalised external author id for Slack: workspace id and user id together. */
export function slackExternalId(teamId: string, userId: string): string {
  return `${teamId}:${userId}`;
}

/**
 * How a Slack account is named: `<workspace id>:<user id>`. Slack writes both ids in capitals, so an
 * operator who types one in small letters or with spaces around it names the same account.
 */
export const SLACK_IDENTITY: ChannelIdentity = Object.freeze({
  kind: 'slack',
  normalise: (externalId: string) => externalId.replace(/\s+/g, '').toUpperCase(),
});

/** Maps a raw Slack event envelope into a Cardea `InboundEvent`, or `undefined` if dropped. */
export function mapSlackEvent(
  envelope: SlackRawEvent,
  botUserId: string,
  defaultTeamId: string,
): InboundEvent | undefined {
  const ev = envelope.event;
  if (!ev || (ev.type !== 'message' && ev.type !== 'app_mention')) return undefined;
  const channel = ev.channel;
  if (!channel) return undefined;

  const teamId = envelope.team_id || defaultTeamId;

  // Handle message_deleted
  if (ev.subtype === 'message_deleted') {
    const ref = ev.deleted_ts ?? ev.ts;
    if (!ref) return undefined;
    return { type: 'deleted', thread: { id: channel }, messageRef: ref };
  }

  // Handle message_changed (edited): emit `edited` with no text (conformance rule)
  if (ev.subtype === 'message_changed') {
    const inner = ev.message;
    if (!inner || inner.bot_id || inner.app_id || inner.user === botUserId) return undefined;
    const ref = inner.ts ?? ev.ts;
    if (!ref) return undefined;
    return { type: 'edited', thread: { id: channel }, messageRef: ref };
  }

  // Drop bot_message and any other bot/app/own messages before the runner
  if (ev.subtype === 'bot_message' || ev.bot_id || ev.app_id) return undefined;
  if (!ev.user || ev.user === botUserId) return undefined;

  const direct = ev.channel_type === 'im' || channel.startsWith('D');
  const mention = ev.type === 'app_mention' || (ev.text?.includes(`<@${botUserId}>`) ?? false);
  const attachments = Array.isArray(ev.files) ? ev.files.length : 0;

  return {
    type: 'message',
    thread: { id: channel },
    author: { id: slackExternalId(teamId, ev.user) },
    text: ev.text ?? '',
    messageRef: ev.ts ?? `${Date.now()}`,
    direct,
    ...(direct ? {} : { mention }),
    attachments,
  };
}

/**
 * Builds the `MessageChannelParts` (and optional webhook `routeHandlers`) for a supported Chat SDK
 * platform: `'slack'`, `'telegram'` or `'discord'`.
 */
export function createChatSdkChannel(options: ChatSdkChannelOptions): ChatSdkChannelResult {
  switch (options.platform) {
    case 'slack':
      return createSlackBoundaryChannel(options);
    case 'telegram':
      return createTelegramBoundaryChannel(options);
    case 'discord':
      return createDiscordBoundaryChannel(options);
    default:
      throw new Error(`Unsupported Chat SDK platform: ${String((options as { platform: unknown }).platform)}`);
  }
}

function createSlackBoundaryChannel(options: SlackChatSdkConfig): ChatSdkChannelResult {
  const secretList = [options.botToken, options.appToken, options.signingSecret, options.noticeDestination];
  const clock = options.clock ?? { now: () => Date.now() };
  const timers: { setTimeout: typeof setTimeout; clearTimeout: typeof clearTimeout } = (options.timers as {
    setTimeout: typeof setTimeout;
    clearTimeout: typeof clearTimeout;
  }) ?? { setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout };
  const baseMs = options.reconnectBaseMs ?? 1_000;
  const maxMs = options.reconnectMaxMs ?? 30_000;

  let disposed = false;
  let state: 'running' | 'reconnecting' | 'stopped' = 'stopped';
  let activeSink: InboundSink | undefined;
  let stopListen: (() => void) | undefined;
  const seenEventIds = new Set<string>();

  const rememberEventId = (id: string | undefined): boolean => {
    if (!id) return true;
    if (seenEventIds.has(id)) return false;
    seenEventIds.add(id);
    if (seenEventIds.size > DEDUP_MAX) {
      const oldest = seenEventIds.values().next().value;
      if (oldest !== undefined) seenEventIds.delete(oldest);
    }
    return true;
  };

  const transport: SlackTransport =
    options.transport ??
    createSlackConnection({
      botToken: options.botToken,
      ...(options.appToken === undefined ? {} : { appToken: options.appToken }),
      ...(options.apiUrl === undefined ? {} : { apiUrl: options.apiUrl }),
    });

  const handleEnvelope = async (envelope: SlackRawEvent): Promise<void> => {
    if (disposed || !activeSink) return;
    if (!rememberEventId(envelope.event_id)) return;
    const botId = envelope.authorizations?.find((to) => to.is_bot)?.user_id ?? transport.botUserId?.() ?? '';
    const teamId = envelope.team_id ?? transport.teamId?.() ?? 'T0UNKNOWN';
    const mapped = mapSlackEvent(envelope, botId, teamId);
    if (!mapped) return;
    // The operator's private reply to the internal assistant is read first and never answered as a guest.
    const user = envelope.event?.user;
    const channel = envelope.event?.channel;
    if (mapped.type === 'message' && options.operatorReply && user && channel) {
      const taken = await options
        .operatorReply({ user, channel, direct: mapped.direct === true, text: mapped.text })
        .catch((error: unknown) => {
          options.onError?.(error);
          return false;
        });
      if (taken) return;
    }
    await activeSink(mapped);
  };

  const sleep = (ms: number, signal: AbortSignal): Promise<void> =>
    new Promise((resolve) => {
      if (signal.aborted || disposed) {
        resolve();
        return;
      }
      const onAbort = () => {
        timers.clearTimeout(handle);
        resolve();
      };
      const handle = timers.setTimeout(() => {
        signal.removeEventListener('abort', onAbort);
        resolve();
      }, ms);
      signal.addEventListener('abort', onAbort, { once: true });
    });

  const parts: MessageChannelParts = {
    traits: { kind: 'message', features: ['text', 'threads', 'edits'] },
    identity: { kind: SLACK_IDENTITY.kind, assurance: 'carrier_attested', selfPairing: true },
    limits: { maxTextLength: SLACK_MAX_TEXT_LENGTH },

    async listen(sink: InboundSink, signal: AbortSignal): Promise<void> {
      if (disposed || signal.aborted) return;
      activeSink = sink;
      const localAbort = new AbortController();
      const onOuterAbort = () => localAbort.abort();
      signal.addEventListener('abort', onOuterAbort, { once: true });
      stopListen = () => localAbort.abort();

      try {
        if (options.mode === 'webhook') {
          state = 'running';
          await new Promise<void>((resolve) => {
            if (localAbort.signal.aborted || disposed) {
              resolve();
              return;
            }
            localAbort.signal.addEventListener('abort', () => resolve(), { once: true });
          });
          return;
        }

        // Socket mode: connect and reconnect with exponential backoff on drop
        let attempt = 0;
        state = 'reconnecting';
        while (!localAbort.signal.aborted && !disposed) {
          try {
            const closed = new Promise<void>((resolve) => {
              void transport.connectSocket!(
                async (env) => {
                  await handleEnvelope(env);
                },
                () => {
                  resolve();
                },
                localAbort.signal,
              )
                .then(() => {
                  if (localAbort.signal.aborted) return;
                  attempt = 0;
                  state = 'running';
                })
                .catch((err) => {
                  options.onError?.(sanitizeError(err, secretList));
                  resolve();
                });
              localAbort.signal.addEventListener('abort', () => resolve(), { once: true });
            });
            await closed;
          } catch (err) {
            options.onError?.(sanitizeError(err, secretList));
          }
          if (localAbort.signal.aborted || disposed) break;
          state = 'reconnecting';
          const delay = Math.min(baseMs * 2 ** attempt, maxMs);
          attempt += 1;
          await sleep(delay, localAbort.signal);
        }
      } catch (err) {
        throw sanitizeError(err, secretList);
      } finally {
        state = 'stopped';
        activeSink = undefined;
        stopListen = undefined;
        signal.removeEventListener('abort', onOuterAbort);
      }
    },

    async deliver(to, text, permit) {
      await handOver(permit, { thread: to.id, text });
      try {
        const { ts } = await transport.postMessage(to.id, text);
        return { messageRef: ts };
      } catch (err) {
        throw deliveryError(err, secretList);
      }
    },

    ...(options.noticeDestination
      ? {
          async notify(notice: { text: string }): Promise<void> {
            try {
              await transport.postMessage(options.noticeDestination!, notice.text);
            } catch (err) {
              throw sanitizeError(err, secretList);
            }
          },
        }
      : {}),

    async dispose(): Promise<void> {
      if (disposed) return;
      disposed = true;
      state = 'stopped';
      stopListen?.();
      activeSink = undefined;
      try {
        await transport.disconnect?.();
      } catch (err) {
        options.onError?.(sanitizeError(err, secretList));
      }
    },
  };

  // Webhook mode: expose one HTTP route handler under `/hooks/<routeId>/events`
  let routeHandlers: RouteHandlers | undefined;
  if (options.mode === 'webhook') {
    const handleWebhook = async (req: PublicRequest): Promise<PublicResponse> => {
      const rawBody = req.rawBody;
      if (!rawBody) {
        return {
          status: 400,
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ error: 'missing body' }),
        };
      }
      const sigHeader = req.headers['x-slack-signature'];
      const tsHeader = req.headers['x-slack-request-timestamp'];
      const signature = Array.isArray(sigHeader) ? sigHeader[0] : sigHeader;
      const timestamp = Array.isArray(tsHeader) ? tsHeader[0] : tsHeader;

      if (
        !options.signingSecret ||
        !signature ||
        !timestamp ||
        !verifySlackSignature({
          signingSecret: options.signingSecret,
          timestamp,
          signature,
          rawBody,
          nowSeconds: Math.floor(clock.now() / 1000),
          maxAgeSeconds: SIGNATURE_WINDOW_SECONDS,
        })
      ) {
        return {
          status: 401,
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ error: 'unauthorized' }),
        };
      }

      let payload: Record<string, unknown>;
      try {
        payload = JSON.parse(rawBody.toString('utf8')) as Record<string, unknown>;
      } catch {
        return {
          status: 400,
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ error: 'invalid json' }),
        };
      }

      // Slack URL verification challenge
      if (payload.type === 'url_verification' && typeof payload.challenge === 'string') {
        return {
          status: 200,
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ challenge: payload.challenge }),
        };
      }

      if (payload.type === 'event_callback') {
        await handleEnvelope(payload as unknown as SlackRawEvent);
      }

      return { status: 200, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ok: true }) };
    };

    routeHandlers = {
      http: {
        events: handleWebhook,
      },
    };
  }

  return {
    parts,
    ...(routeHandlers ? { routeHandlers } : {}),
    status: () => state,
  };
}
