// The Gemini Live wire (PANT-2921, D33, grill L16). This is the one file that imports the AI SDK's
// Google realtime model: the SDK builds the server WebSocket config, the `setup` message, the client
// events and parses the server's events; Cardea owns the socket. Every realtime type in the SDK is
// `Experimental_`, so the versions are pinned exactly and the conformance suite runs against the fake
// Live server: a drift fails there.
//
// Three frames the SDK does not serialize are built here and nowhere else: a model-role `clientContent`
// turn (a line Cardea spoke in the Live voice's stead, L5), the history a reopened session starts with
// (L12), and the screening notice at a turn boundary (PANT-3009). The SDK's `context-append` is a no-op
// for Google, and its text item is the caller's side.
//
// Nothing here logs. The headers carry the key: they go to the socket and nowhere else.
import { Experimental_GoogleRealtimeModel } from '@ai-sdk/google';
import type { RealtimeFunctionDeclaration, RealtimeUsage } from '@cardea/conversation';

/** Google's own address; a test points `baseURL` at the fake Live server. */
export const GOOGLE_LIVE_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta';

/** What a session's `setup` holds: fixed for the session (L9). */
export interface LiveSetup {
  /** The fixed rules, then the persona and flair, fenced and capped as the turn loop builds them. */
  instructions: string;
  voice: string;
  functions: readonly RealtimeFunctionDeclaration[];
  /** `text_out` gate mode: Live answers in text, which Cardea guards and speaks through TTS. */
  textOut: boolean;
}

/** A line of history for a reopened session: what the caller said, and what was said to them. */
export interface LiveHistoryLine {
  role: 'user' | 'model';
  text: string;
}

/** A notice as the text model's input renders a `system_notice` part: JSON text in a labelled block. */
export const noticeBlock = (text: string): string => `[notice]\n${JSON.stringify(text.slice(0, 2000))}\n[end notice]`;

/** Live's server events, as Cardea uses them. `responseId` is the SDK's synthetic id per model turn. */
export type LiveEvent =
  | { type: 'ready' }
  /** Base64 of 24 kHz 16-bit PCM. */
  | { type: 'audio'; responseId: string; data: string }
  /** A piece of the reply in `text_out` mode. */
  | { type: 'text'; responseId: string; text: string }
  /** A piece of the transcript of the reply's audio. */
  | { type: 'transcript'; responseId: string; text: string }
  /** The caller's words so far in one input item (the whole item, not a piece). */
  | { type: 'heard'; itemId: string; text: string }
  /** The caller spoke over the reply; Live stopped generating it. */
  | { type: 'interrupted' }
  /** The caller began to speak; a barge-in only when something is playing (xAI, PANT-3626). */
  | { type: 'speech_started' }
  | { type: 'turn_complete'; responseId: string }
  | { type: 'function_call'; responseId: string; callId: string; name: string; arguments: string }
  | { type: 'function_cancelled'; callIds: readonly string[] }
  | { type: 'usage'; usage: RealtimeUsage }
  /** The server will close the session soon. */
  | { type: 'go_away' };

/** What one message to a live model takes: a frame, a few in order, or nothing. */
export type LiveFrames = string | readonly string[] | undefined;

/** One Live connection's frames, for one session. */
export interface LiveWire {
  readonly url: string;
  /** Handshake headers. They hold the key: never logged. */
  readonly headers: Readonly<Record<string, string>>;
  setup(setup: LiveSetup): string;
  /** 16 kHz 16-bit PCM from the caller. */
  audio(pcm16k: Uint8Array): string;
  /** A model-role turn: a line spoken outside Live (TTS), so Live's history matches what was said. */
  said(line: string): string;
  /** The history a reopened session starts from, with no turn complete: Live waits for the caller. */
  history(lines: readonly LiveHistoryLine[]): LiveFrames;
  /**
   * The application's notice (the screening progress, by question id), with no turn complete. It is a
   * labelled data block, as the text model gets a `system_notice` part; it never holds caller text.
   */
  notice(text: string): string;
  /** Words the other party typed or a caption gave, which want an answer. */
  typed(text: string): LiveFrames;
  functionResult(callId: string, name: string, result: unknown): Promise<LiveFrames>;
  /** A parser for one session's server frames; it keeps the SDK's turn state. */
  parser(): (frame: string) => LiveEvent[];
}

export interface LiveWireOptions {
  apiKey: string;
  model: string;
  baseURL?: string;
}

type SdkEvent = { type: string; [key: string]: unknown };

const count = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;

/** The SDK's usage, by kind. Totals without a split count as text: the mapping weighs them no higher. */
export function usageOf(usage: unknown): RealtimeUsage | undefined {
  if (typeof usage !== 'object' || usage === null) return undefined;
  const u = usage as Record<string, unknown>;
  const inputAudio = count(u.inputAudioTokens);
  const outputAudio = count(u.outputAudioTokens);
  const inputText = count(u.inputTextTokens) ?? Math.max(0, (count(u.inputTokens) ?? 0) - (inputAudio ?? 0));
  const outputText = count(u.outputTextTokens) ?? Math.max(0, (count(u.outputTokens) ?? 0) - (outputAudio ?? 0));
  return {
    inputTextTokens: inputText,
    inputAudioTokens: inputAudio ?? 0,
    outputTextTokens: outputText,
    outputAudioTokens: outputAudio ?? 0,
  };
}

function mapEvent(event: SdkEvent): LiveEvent[] {
  const str = (key: string): string => (typeof event[key] === 'string' ? (event[key] as string) : '');
  switch (event.type) {
    case 'session-created':
      return [{ type: 'ready' }];
    case 'audio-delta':
      return [{ type: 'audio', responseId: str('responseId'), data: str('delta') }];
    case 'text-delta':
      return [{ type: 'text', responseId: str('responseId'), text: str('delta') }];
    case 'audio-transcript-delta':
      return [{ type: 'transcript', responseId: str('responseId'), text: str('delta') }];
    case 'input-transcription-completed':
      return [{ type: 'heard', itemId: str('itemId'), text: str('transcript') }];
    case 'speech-started':
      return [{ type: 'interrupted' }];
    case 'response-done': {
      const usage = usageOf(event.usage);
      const done: LiveEvent = { type: 'turn_complete', responseId: str('responseId') };
      return usage ? [{ type: 'usage', usage }, done] : [done];
    }
    case 'function-call-arguments-done':
      return [
        {
          type: 'function_call',
          responseId: str('responseId'),
          callId: str('callId'),
          name: str('name'),
          arguments: str('arguments'),
        },
      ];
    case 'custom': {
      const raw = event.raw as Record<string, unknown> | undefined;
      switch (event.rawType) {
        case 'goAway':
          return [{ type: 'go_away' }];
        case 'usageMetadata': {
          const usage = usageOf(event.usage);
          return usage ? [{ type: 'usage', usage }] : [];
        }
        case 'toolCallCancellation': {
          const ids = (raw?.toolCallCancellation as { ids?: unknown } | undefined)?.ids;
          return [
            {
              type: 'function_cancelled',
              callIds: Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : [],
            },
          ];
        }
        default:
          return [];
      }
    }
    default:
      return [];
  }
}

/** The wire for one session. Never throws on a server frame: an unreadable one gives no events. */
export async function createLiveWire(opts: LiveWireOptions): Promise<LiveWire> {
  const model = new Experimental_GoogleRealtimeModel(opts.model, {
    provider: 'google.realtime',
    baseURL: (opts.baseURL ?? GOOGLE_LIVE_BASE_URL).replace(/\/+$/, ''),
    headers: { 'x-goog-api-key': opts.apiKey },
  });
  const connection = await model.getServerWebSocketConfig();
  const frame = (event: unknown): string => {
    const serialized = model.serializeClientEvent(event as Parameters<typeof model.serializeClientEvent>[0]);
    if (serialized === null || serialized instanceof Promise) throw new Error('the realtime SDK changed shape');
    return JSON.stringify(serialized);
  };
  const toText = (line: string): string => line.slice(0, 4000);
  return Object.freeze({
    url: connection.url,
    headers: Object.freeze({ ...connection.headers }),
    setup(setup: LiveSetup): string {
      const encoded = frame({
        type: 'session-update',
        config: {
          instructions: setup.instructions,
          voice: setup.voice,
          outputModalities: [setup.textOut ? 'text' : 'audio'],
          inputAudioFormat: { type: 'audio/pcm', rate: 16000 },
          inputAudioTranscription: {},
          ...(setup.textOut ? {} : { outputAudioTranscription: {} }),
          tools: setup.functions.map((fn) => ({
            type: 'function',
            name: fn.name,
            description: fn.description,
            parameters: fn.parameters,
          })),
        },
      });
      // The SDK has no Google end-of-speech setting. Allow a pause between booking details.
      const { setup: session } = JSON.parse(encoded);
      const input = session.realtimeInputConfig ?? {};
      return JSON.stringify({
        setup: {
          ...session,
          realtimeInputConfig: {
            ...input,
            automaticActivityDetection: { ...input.automaticActivityDetection, silenceDurationMs: 800 },
          },
        },
      });
    },
    audio: (pcm16k: Uint8Array) => frame({ type: 'input-audio-append', audio: Buffer.from(pcm16k).toString('base64') }),
    said: (line: string) =>
      JSON.stringify({
        clientContent: { turns: [{ role: 'model', parts: [{ text: toText(line) }] }], turnComplete: false },
      }),
    history(lines: readonly LiveHistoryLine[]) {
      const turns = lines
        .filter((line) => line.text.trim().length > 0)
        .map((line) => ({ role: line.role, parts: [{ text: toText(line.text) }] }));
      return turns.length === 0 ? undefined : JSON.stringify({ clientContent: { turns, turnComplete: false } });
    },
    notice: (text: string) =>
      JSON.stringify({
        clientContent: { turns: [{ role: 'user', parts: [{ text: noticeBlock(text) }] }], turnComplete: false },
      }),
    typed: (text: string) => JSON.stringify({ realtimeInput: { text } }),
    async functionResult(callId: string, name: string, result: unknown): Promise<string> {
      const serialized = await model.serializeClientEvent({
        type: 'conversation-item-create',
        item: { type: 'function-call-output', callId, name, output: JSON.stringify(result) },
      } as Parameters<typeof model.serializeClientEvent>[0]);
      if (serialized === null) throw new Error('the realtime SDK changed shape');
      return JSON.stringify(serialized);
    },
    parser() {
      const parse = model.createServerEventParser();
      return (text: string): LiveEvent[] => {
        let raw: unknown;
        try {
          raw = JSON.parse(text);
        } catch {
          return [];
        }
        if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return [];
        try {
          const parsed = parse(raw) as SdkEvent | SdkEvent[];
          return (Array.isArray(parsed) ? parsed : [parsed]).flatMap(mapEvent);
        } catch {
          return [];
        }
      };
    },
  });
}
