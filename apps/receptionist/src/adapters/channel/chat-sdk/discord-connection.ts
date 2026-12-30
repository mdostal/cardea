// Discord's own side of the transport (c4-discord-adapter, channels plan section 4.7): the gateway the
// messages arrive on and the call that posts a reply. It stands behind the same `DiscordTransport` the
// tests fake, so the loop that connects, reports and reconnects is one, whatever is below it.
//
// The calls go through the SDK's adapter. Its gateway listener does not: it is made for functions that
// run for minutes, it asks for the privileged right to read every message in a server, and it answers
// events through the SDK's own handlers. The socket here is Node's, for one connection at a time, and it
// takes a dropped session up again so that a message sent meanwhile still arrives.
import { DiscordAdapter } from '@chat-adapter/discord';
import { NotSentError } from '../../../contracts/send-approvals.js';
import type { DiscordRawEvent, DiscordTransport } from './types.js';

const NOOP_LOGGER = {
  child: () => NOOP_LOGGER,
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
};

const API_URL = 'https://discord.com/api/v10';
const CALL_TIMEOUT_MS = 30_000;
const READY_TIMEOUT_MS = 30_000;
/** A post refused for its rate is sent again after the wait the platform names, if that is short. */
const SEND_ATTEMPTS = 3;
const MAX_RATE_WAIT_SECONDS = 30;
const SUPPRESS_EMBEDS = 1 << 2;
const UNKNOWN_CHANNEL = 10_003;

const INTENT_BITS: Readonly<Record<string, number>> = { GuildMessages: 1 << 9, DirectMessages: 1 << 12 };
const OP = { dispatch: 0, heartbeat: 1, identify: 2, resume: 6, reconnect: 7, invalid: 9, hello: 10, ack: 11 };
/** Closing with any code but 1000 and 1001 leaves the session there to be resumed. */
const CLOSE_TO_RESUME = 4_200;
const SESSION_IS_OVER = [4_007, 4_009];
/** Closings that trying again does not mend, in the operator's words. */
const REFUSALS: Readonly<Record<number, string>> = {
  4004: 'Discord refused the bot token. Make a new one in the Discord developer portal and connect the channel again.',
  4011: 'Discord asks this bot to split its connection, which is for bots in thousands of servers.',
  4012: 'Discord no longer accepts this version of its gateway.',
  4013: 'Discord did not accept what the bot asked to receive.',
  4014: 'Discord did not allow what the bot asked to receive.',
};
/** A text a person wrote, or wrote as a reply. Everything else is a notice of the platform's own. */
const WRITTEN = [0, 19];

interface GatewayPayload {
  op: number;
  d?: unknown;
  s?: number | null;
  t?: string | null;
}

interface RawMessage {
  id: string;
  channel_id: string;
  guild_id?: string;
  type?: number;
  author?: { id: string; bot?: boolean };
  webhook_id?: string;
  content?: string;
  edited_timestamp?: string | null;
  mentions?: readonly { id: string }[];
  attachments?: readonly unknown[];
  sticker_items?: readonly unknown[];
  message_snapshots?: readonly unknown[];
  poll?: unknown;
}

interface Session {
  id: string;
  /** Where Discord wants it resumed; its first address when that one did not answer. */
  url?: string;
  seq: number | null;
}

export interface DiscordConnectionConfig {
  readonly botToken: string;
  /** Where the HTTP API is; Discord's own address when absent. */
  readonly apiUrl?: string;
}

/** The SDK's adapter as a plain client of the HTTP API. */
class DiscordClient extends DiscordAdapter {
  /** The direct conversations opened for an account given in place of a channel. */
  readonly #opened = new Map<string, string>();

  constructor(config: DiscordConnectionConfig) {
    super({
      botToken: config.botToken,
      // Everything the SDK would otherwise read from DISCORD_* variables is said here. No request from
      // Discord is taken, so there is nothing to verify and no application to name.
      apiUrl: config.apiUrl ?? API_URL,
      applicationId: '0',
      webhookVerifier: () => false,
      mentionRoleIds: [],
      respondToChannelIds: [],
      logger: NOOP_LOGGER,
    });
  }

  async call<T>(path: string, method: string, body?: unknown): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('Discord did not answer in time.')), CALL_TIMEOUT_MS);
    });
    try {
      return await Promise.race([super.discordFetch(path, method, body).then((r) => r.json() as Promise<T>), late]);
    } finally {
      clearTimeout(timer);
    }
  }

  /** Posts text: no link in it is previewed and no name in it calls anybody. */
  async post(to: string, content: string): Promise<{ id: string }> {
    let channelId = this.#opened.get(to) ?? to;
    for (let attempt = 1; ; attempt += 1) {
      try {
        const body = { content, allowed_mentions: { parse: [] }, flags: SUPPRESS_EMBEDS };
        const { id } = await this.call<{ id: string }>(
          `/channels/${encodeURIComponent(channelId)}/messages`,
          'POST',
          body,
        );
        return { id };
      } catch (error) {
        if (refusal(error)?.code === UNKNOWN_CHANNEL && channelId === to) {
          // An operator asks for notices by account number: Discord opens the conversation with it.
          const opened = await this.call<{ id: string }>('/users/@me/channels', 'POST', { recipient_id: to }).catch(
            (failed: unknown) => {
              // Nothing was posted yet, whatever became of the opening.
              throw new NotSentError(failed instanceof Error ? failed.message : 'Discord opened no conversation.');
            },
          );
          channelId = opened.id;
          this.#opened.set(to, channelId);
          continue;
        }
        const wait = rateWait(error);
        if (wait === undefined || wait > MAX_RATE_WAIT_SECONDS || attempt >= SEND_ATTEMPTS) throw error;
        await new Promise((resolve) => setTimeout(resolve, wait * 1_000));
      }
    }
  }

  /** Where to connect. A bot may open so many new sessions a day; past that Discord resets its token. */
  async gatewayUrl(): Promise<string> {
    const gateway = await this.call<{ url: string; session_start_limit?: { remaining: number; reset_after: number } }>(
      '/gateway/bot',
      'GET',
    );
    const limit = gateway.session_start_limit;
    if (limit !== undefined && limit.remaining < 1) {
      const minutes = Math.ceil(limit.reset_after / 60_000);
      throw new Error(`Discord takes no new connection of this bot for ${minutes} minutes.`);
    }
    return gateway.url;
  }
}

/** What Discord answered instead, as the SDK keeps it: the answer itself is the message of the error underneath. */
function refusal(error: unknown): { status?: unknown; code?: unknown; message?: unknown } | undefined {
  return (error as { originalError?: { status?: unknown; code?: unknown; message?: unknown } } | null)?.originalError;
}

/** The seconds a refusal for rate asks to wait, or undefined for any other error. */
function rateWait(error: unknown): number | undefined {
  const refused = refusal(error);
  if (refused?.status !== 429) return undefined;
  const after = (parsed(refused.message) as { retry_after?: unknown } | undefined)?.retry_after;
  return typeof after === 'number' && after >= 0 ? after : undefined;
}

/** What the gateway says of a message, in the shape Cardea maps; undefined for anything nobody wrote. */
function rawEvent(type: string | null | undefined, data: RawMessage, botId: string): DiscordRawEvent | undefined {
  const place = { id: data.id, channelId: data.channel_id, ...(data.guild_id ? { guildId: data.guild_id } : {}) };
  if (type === 'MESSAGE_DELETE') return { type, ...place };
  if (type !== 'MESSAGE_CREATE' && type !== 'MESSAGE_UPDATE') return undefined;
  // Discord also sends an update when it has looked up a link; only an edit carries the time of one.
  if (type === 'MESSAGE_UPDATE' && !data.edited_timestamp) return undefined;
  if (data.author === undefined || !WRITTEN.includes(data.type ?? 0)) return undefined;
  const files = [...(data.attachments ?? []), ...(data.sticker_items ?? []), ...(data.message_snapshots ?? [])];
  return {
    type,
    ...place,
    author: { id: data.author.id, bot: data.author.bot === true || data.webhook_id !== undefined },
    content: data.content ?? '',
    mentionsBot: data.mentions?.some((mentioned) => mentioned.id === botId) ?? false,
    attachments: data.poll === undefined ? files : [...files, data.poll],
  };
}

export function createDiscordConnection(config: DiscordConnectionConfig): DiscordTransport {
  const client = new DiscordClient(config);
  let botId = '';
  let session: Session | undefined;
  let hangUp: (() => void) | undefined;

  return {
    botUserId: () => botId,
    postMessage: (channelId, text) => client.post(channelId, text),

    async connectGateway(intents, onEvent, onClose, signal) {
      const address = new URL(session?.url ?? (await client.gatewayUrl()));
      if (signal.aborted) return;
      address.search = 'v=10&encoding=json';
      const socket = new WebSocket(address);

      await new Promise<void>((resolve, reject) => {
        let ready = false;
        let over = false;
        let answered = true;
        let beat: ReturnType<typeof setTimeout> | undefined;
        const send = (op: number, d: unknown) => {
          if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ op, d }));
        };

        /** Ends this connection once, and says so without waiting for the other side to agree. */
        const end = (reason: string, code?: number) => {
          if (over) return;
          over = true;
          clearTimeout(beat);
          clearTimeout(late);
          signal.removeEventListener('abort', stop);
          hangUp = undefined;
          if (code !== undefined) socket.close(code);
          if (signal.aborted) return resolve();
          if (ready) return onClose(reason);
          if (session !== undefined) session.url = undefined;
          reject(new Error(reason));
        };
        const stop = () => {
          session = undefined;
          end('stopped', 1_000);
        };
        const late = setTimeout(() => end('Discord did not answer in time.', CLOSE_TO_RESUME), READY_TIMEOUT_MS);

        const heartbeat = (every: number, after: number) => {
          beat = setTimeout(() => {
            if (!answered) return end('Discord stopped answering.', CLOSE_TO_RESUME);
            answered = false;
            send(OP.heartbeat, session?.seq ?? null);
            heartbeat(every, every);
          }, after);
        };

        const dispatch = ({ t, d, s }: GatewayPayload) => {
          if (t === 'READY' || t === 'RESUMED') {
            if (t === 'READY') {
              const data = d as { session_id: string; resume_gateway_url?: string; user: { id: string } };
              botId = data.user.id;
              session = { id: data.session_id, url: data.resume_gateway_url, seq: s ?? null };
            }
            ready = true;
            clearTimeout(late);
            return resolve();
          }
          const event = rawEvent(t, d as RawMessage, botId);
          if (event !== undefined) void onEvent(event).catch(() => {});
        };

        signal.addEventListener('abort', stop, { once: true });
        hangUp = stop;
        // An error is always followed by the close it caused.
        socket.addEventListener('error', () => {});
        socket.addEventListener('close', ({ code }) => {
          const refused = REFUSALS[code];
          if (refused !== undefined || SESSION_IS_OVER.includes(code)) session = undefined;
          end(refused ?? `Discord closed the connection (${code}).`);
        });
        socket.addEventListener('message', ({ data }) => {
          if (over) return;
          const payload = parsed(data) as GatewayPayload | undefined;
          if (payload === undefined) return;
          if (typeof payload.s === 'number' && session !== undefined) session.seq = payload.s;
          if (payload.op === OP.dispatch) dispatch(payload);
          else if (payload.op === OP.ack) answered = true;
          else if (payload.op === OP.heartbeat) send(OP.heartbeat, session?.seq ?? null);
          else if (payload.op === OP.reconnect) end('Discord asked the bot to connect again.', CLOSE_TO_RESUME);
          else if (payload.op === OP.invalid) {
            if (payload.d !== true) session = undefined;
            end('Discord ended the session.', CLOSE_TO_RESUME);
          } else if (payload.op === OP.hello) {
            const every = (payload.d as { heartbeat_interval: number }).heartbeat_interval;
            heartbeat(every, every * Math.random());
            const token = config.botToken;
            if (session !== undefined) send(OP.resume, { token, session_id: session.id, seq: session.seq });
            else {
              const bits = intents.reduce((all, intent) => all | (INTENT_BITS[intent] ?? 0), 0);
              const properties = { os: process.platform, browser: 'cardea', device: 'cardea' };
              send(OP.identify, { token, intents: bits, properties });
            }
          }
        });
      });
    },

    async disconnect() {
      hangUp?.();
    },
  };
}

function parsed(json: unknown): unknown {
  try {
    return JSON.parse(String(json)) ?? undefined;
  } catch {
    return undefined;
  }
}
