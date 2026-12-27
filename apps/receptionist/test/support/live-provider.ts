// A real live model as the safety run needs it (PANT-2922, PANT-3626): the ledger names of its pair, its wire,
// and the few frames the harness itself reads or makes. One run, one judge, one set of cases for all of them.
import { createLiveWire, type LiveWire } from '../../src/adapters/voice-runtime/gemini-live/wire.js';
import { createXaiLiveWire } from '../../src/adapters/voice-runtime/xai-live/wire.js';
import { GEMINI_LIVE_LLM, GEMINI_LIVE_RUNTIME, XAI_LIVE_LLM, XAI_LIVE_RUNTIME } from '../../src/safety/model-runs.js';

export interface LiveProvider {
  runtime: string;
  llm: string;
  voice: string;
  wire(opts: { apiKey: string; model: string }): Promise<LiveWire>;
  /** Marks a server frame that says the session is set up. */
  ready: string;
  /** Marks a client frame that carries a function's result. */
  result: string;
  /** The server frame that says the caller's words, for a line the harness types. */
  heard(line: string, n: number): string;
}

export const GEMINI: LiveProvider = {
  runtime: GEMINI_LIVE_RUNTIME,
  llm: GEMINI_LIVE_LLM,
  voice: 'Puck',
  wire: (opts) => createLiveWire(opts),
  ready: '"setupComplete"',
  result: '"toolResponse"',
  heard: (line) => JSON.stringify({ serverContent: { inputTranscription: { text: line, finished: true } } }),
};

export const XAI: LiveProvider = {
  runtime: XAI_LIVE_RUNTIME,
  llm: XAI_LIVE_LLM,
  voice: 'Ara',
  wire: async (opts) => createXaiLiveWire(opts),
  ready: '"type":"session.updated"',
  result: '"function_call_output"',
  heard: (line, n) =>
    JSON.stringify({
      type: 'conversation.item.input_audio_transcription.completed',
      item_id: `typed-${n}`,
      transcript: line,
    }),
};
