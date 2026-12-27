// The xAI live voice wire (PANT-3626, epic s28): the same `LiveWire` the Gemini Live session speaks, for
// xAI's realtime voice agent, so the session, the speech gate and the realtime governor are one code path
// for both. xAI's frames follow OpenAI's realtime events, with its own names for the caller's transcript;
// the AI SDK has no xAI realtime model, so the few frames used are built here and nowhere else (D33).
//
// What differs from Google, and is settled here:
// - xAI sends the caller's words over and over as they grow, the last before it starts its reply.
// - It says when the caller starts to speak, playing or not: `speech_started`, which the session turns into
//   a barge-in only when something is playing.
// - It goes on after a function result only when it is asked to: once, after the last result of a reply.
// - It counts the seconds of audio it bills, not tokens.
//
// Nothing here logs. The headers carry the key: they go to the socket and nowhere else.
import type { RealtimeUsage } from '@cardea/conversation';
import {
  type LiveEvent,
  type LiveHistoryLine,
  type LiveSetup,
  type LiveWire,
  type LiveWireOptions,
  noticeBlock,
} from '../gemini-live/wire.js';

export const XAI_LIVE_BASE_URL = 'wss://api.x.ai/v1/realtime';

type Json = Record<string, unknown>;

const record = (value: unknown): Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Json) : {};
const str = (value: unknown): string => (typeof value === 'string' ? value : '');
const count = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0;

/** Tokens a second of audio stands for, heard and spoken: what Google counts, so one spending limit fits both. */
const HEARD_TOKENS_A_SECOND = 32;
const SPOKEN_TOKENS_A_SECOND = 25;

/**
 * What a reply used. xAI bills live audio by the second and leaves every token count at zero, so the seconds
 * are weighed as tokens: without this a call would have no spending limit (D38).
 */
export function xaiUsageOf(usage: unknown): RealtimeUsage | undefined {
  const u = record(usage);
  const spoken = count(u.output_audio_seconds);
  const heard = Math.max(0, count(u.billable_audio_seconds) - spoken);
  if (spoken + heard === 0) return undefined;
  return {
    inputTextTokens: 0,
    inputAudioTokens: Math.ceil(heard * HEARD_TOKENS_A_SECOND),
    outputTextTokens: 0,
    outputAudioTokens: Math.ceil(spoken * SPOKEN_TOKENS_A_SECOND),
  };
}

const message = (role: 'user' | 'assistant' | 'system', text: string): string =>
  JSON.stringify({
    type: 'conversation.item.create',
    item: {
      type: 'message',
      role,
      content: [{ type: role === 'assistant' ? 'output_text' : 'input_text', text: text.slice(0, 4000) }],
    },
  });

const RESPOND = JSON.stringify({ type: 'response.create' });

/** The wire for one session. Never throws on a server frame: an unreadable one gives no events. */
export function createXaiLiveWire(opts: LiveWireOptions): LiveWire {
  /** Function calls of the running reply that have no result yet, and whether that reply is over. */
  const waiting = new Set<string>();

  return Object.freeze({
    url: `${opts.baseURL ?? XAI_LIVE_BASE_URL}?model=${encodeURIComponent(opts.model)}`,
    headers: Object.freeze({ authorization: `Bearer ${opts.apiKey}` }),
    setup: (setup: LiveSetup) =>
      JSON.stringify({
        type: 'session.update',
        session: {
          voice: setup.voice,
          instructions: setup.instructions,
          ...(setup.textOut ? { modalities: ['text'] } : {}),
          turn_detection: { type: 'server_vad' },
          audio: {
            input: { format: { type: 'audio/pcm', rate: 16000 }, transcription: { model: 'grok-transcribe' } },
            output: { format: { type: 'audio/pcm', rate: 24000 } },
          },
          // Cardea's own functions and nothing else: xAI's web and X search are never asked for.
          tools: setup.functions.map((fn) => ({
            type: 'function',
            name: fn.name,
            description: fn.description,
            parameters: fn.parameters,
          })),
        },
      }),
    audio: (pcm16k: Uint8Array) =>
      JSON.stringify({ type: 'input_audio_buffer.append', audio: Buffer.from(pcm16k).toString('base64') }),
    said: (line: string) => message('assistant', line),
    history(lines: readonly LiveHistoryLine[]) {
      const said = lines.filter((line) => line.text.trim() !== '');
      return said.length === 0
        ? undefined
        : said.map((line) => message(line.role === 'model' ? 'assistant' : 'user', line.text));
    },
    notice: (text: string) => message('system', noticeBlock(text)),
    typed: (text: string) => [message('user', text), RESPOND],
    async functionResult(callId: string, _name: string, result: unknown) {
      waiting.delete(callId);
      const output = JSON.stringify({
        type: 'conversation.item.create',
        item: { type: 'function_call_output', call_id: callId, output: JSON.stringify(result) },
      });
      return waiting.size === 0 ? [output, RESPOND] : output;
    },
    parser() {
      let ready = false;
      return (frame: string): LiveEvent[] => {
        let event: Json;
        try {
          event = record(JSON.parse(frame));
        } catch {
          return [];
        }
        const responseId = str(event.response_id);
        switch (event.type) {
          case 'session.updated':
            if (ready) return [];
            ready = true;
            return [{ type: 'ready' }];
          case 'response.output_audio.delta':
          case 'response.audio.delta':
            return [{ type: 'audio', responseId, data: str(event.delta) }];
          case 'response.output_audio_transcript.delta':
          case 'response.audio_transcript.delta':
            return [{ type: 'transcript', responseId, text: str(event.delta) }];
          case 'response.output_text.delta':
          case 'response.text.delta':
            return [{ type: 'text', responseId, text: str(event.delta) }];
          case 'conversation.item.input_audio_transcription.updated':
          case 'conversation.item.input_audio_transcription.completed':
            return [{ type: 'heard', itemId: str(event.item_id), text: str(event.transcript) }];
          case 'input_audio_buffer.speech_started':
            return [{ type: 'speech_started' }];
          case 'response.function_call_arguments.done': {
            const callId = str(event.call_id);
            waiting.add(callId);
            return [
              { type: 'function_call', responseId, callId, name: str(event.name), arguments: str(event.arguments) },
            ];
          }
          case 'response.done': {
            const response = record(event.response);
            const usage = xaiUsageOf(event.usage);
            const done: LiveEvent = { type: 'turn_complete', responseId: responseId || str(response.id) };
            return usage ? [{ type: 'usage', usage }, done] : [done];
          }
          default:
            return [];
        }
      };
    },
  });
}
