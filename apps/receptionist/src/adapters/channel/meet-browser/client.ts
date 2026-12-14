// The connection to the meeting bot: MCP over HTTP on this machine, through the MCP client SDK. Only
// this file under `meet-browser/` imports the SDK (J3.99).
//
// Trust rules.
// - Every request, whatever made it, goes through `loopbackFetch`: an address that is not loopback is
//   refused before a byte is sent, and a redirect is never followed.
// - An answer is data. `call` hands the text of an error to the caller, which maps it to a word of its
//   own (states.ts); nothing here logs or throws what the bot said.
// - One connection is one meeting. A connection that is gone is not made again.
import { Client, ProtocolError, StreamableHTTPClientTransport, type Transport } from '@modelcontextprotocol/client';
import { isLoopbackUrl, NotLoopbackError } from './settings.js';

/** The bot did not answer: it is not there, it stopped, or it took too long. */
export class BotGoneError extends Error {
  constructor() {
    super('the meeting bot did not answer');
    this.name = 'BotGoneError';
  }
}

/** What a tool answered. `text` is the bot's own and goes no further than states.ts. */
export type BotAnswer = { ok: true; value: unknown } | { ok: false; text: string };

export interface CallLimits {
  timeoutMs: number;
  signal?: AbortSignal;
}

export interface BotConnection {
  tools(limits: CallLimits): Promise<string[]>;
  call(tool: string, args: Record<string, unknown>, limits: CallLimits): Promise<BotAnswer>;
  /** What was said so far by the people in the meeting, as the bot sends it; undefined when it has nothing. */
  transcript(limits: CallLimits): Promise<unknown>;
  /** Called when somebody finished saying something. */
  onTranscript(cb: () => void): void;
  close(): Promise<void>;
}

const TRANSCRIPT = 'transcript://live';
const CLOSE_MS = 3_000;

/** `fetch` for this machine only. */
export const loopbackFetch = async (input: string | URL, init?: RequestInit): Promise<Response> => {
  if (!isLoopbackUrl(new URL(input))) throw new NotLoopbackError();
  const response = await globalThis.fetch(input, { ...init, redirect: 'manual' });
  if (response.status >= 300 && response.status < 400) {
    await response.body?.cancel();
    throw new NotLoopbackError();
  }
  return response;
};

/** The header the bot reads its settings for one connection from. Plain ASCII, whatever the name holds. */
function settingsHeader(displayName: string): string {
  const settings = {
    name: displayName,
    // Cardea decides when the receptionist stops talking; the bot does not interrupt itself.
    transcription_controller_args: { no_speech_event_delay: 3600 },
  };
  return JSON.stringify(settings).replace(
    /[\u007f-￿]/g,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );
}

/** Opens the wire to the bot. Tests pass an in-memory one. */
export type OpenWire = (botUrl: string, displayName: string) => Transport;

export const httpWire: OpenWire = (botUrl, displayName) =>
  new StreamableHTTPClientTransport(new URL('/mcp/', botUrl), {
    fetch: loopbackFetch,
    requestInit: { headers: { 'joinly-settings': settingsHeader(displayName) } },
    // Nothing is tried again behind the adapter's back: it notices by itself that the bot is gone.
    reconnectionOptions: {
      initialReconnectionDelay: 1_000,
      maxReconnectionDelay: 1_000,
      reconnectionDelayGrowFactor: 1,
      maxRetries: 0,
    },
  });

const textOf = (content: unknown): string =>
  (Array.isArray(content) ? content : [])
    .map((item) => (typeof item?.text === 'string' ? item.text : ''))
    .join('\n')
    .slice(0, 2_000);

/** Settles within `ms`, whatever `work` does. */
async function atMost(ms: number, work: Promise<unknown>): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([
    work.catch(() => {}),
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, ms);
    }),
  ]);
  clearTimeout(timer);
}

export async function connectBot(
  opts: { botUrl: string; displayName: string; openWire?: OpenWire },
  limits: CallLimits,
): Promise<BotConnection> {
  const wire = (opts.openWire ?? httpWire)(opts.botUrl, opts.displayName);
  const client = new Client({ name: 'cardea', version: '1' }, { capabilities: {} });
  const heard: (() => void)[] = [];
  client.setNotificationHandler('notifications/resources/updated', ({ params }) => {
    if (params.uri === TRANSCRIPT) for (const cb of heard) cb();
  });

  const request = (given: CallLimits) => ({
    timeout: given.timeoutMs,
    ...(given.signal === undefined ? {} : { signal: given.signal }),
  });
  /** Runs one request; anything but an answer of the bot is `BotGoneError`, without its reason. */
  const asked = async <T>(work: Promise<T>): Promise<T | ProtocolError> => {
    try {
      return await work;
    } catch (error) {
      if (error instanceof ProtocolError) return error;
      if (error instanceof NotLoopbackError || error instanceof BotGoneError) throw error;
      throw new BotGoneError();
    }
  };
  const close = async () => {
    if (wire instanceof StreamableHTTPClientTransport) await atMost(CLOSE_MS, wire.terminateSession());
    await atMost(CLOSE_MS, client.close());
  };

  try {
    const connected = await asked(client.connect(wire, request(limits)));
    if (connected instanceof ProtocolError) throw new BotGoneError();
  } catch (error) {
    await close();
    throw error;
  }

  return {
    async tools(given) {
      const answer = await asked(client.listTools(undefined, request(given)));
      return answer instanceof ProtocolError ? [] : answer.tools.map((tool) => tool.name);
    },
    async call(tool, args, given) {
      const answer = await asked(client.callTool({ name: tool, arguments: args }, request(given)));
      if (answer instanceof ProtocolError) return { ok: false, text: answer.message.slice(0, 2_000) };
      if (answer.isError === true) return { ok: false, text: textOf(answer.content) };
      return { ok: true, value: answer.structuredContent };
    },
    async transcript(given) {
      const answer = await asked(client.readResource({ uri: TRANSCRIPT }, request(given)));
      if (answer instanceof ProtocolError) return undefined;
      const [first] = answer.contents;
      try {
        return first !== undefined && 'text' in first ? JSON.parse(first.text) : undefined;
      } catch {
        return undefined;
      }
    },
    onTranscript(cb) {
      heard.push(cb);
      // Without it nothing is lost: the transcript is read at a steady pace as well.
      client.subscribeResource({ uri: TRANSCRIPT }, { timeout: 5_000 }).catch(() => {});
    },
    close,
  };
}
