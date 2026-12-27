// The voice runtimes whose model hears the caller and speaks for itself (PANT-2921, PANT-3626): one session,
// one speech gate and one governor for all of them, so the phone, meetings and the wizard ask here whether a
// runtime is one, and never name a provider.
import { GeminiLiveSettingsSchema, liveVoiceOf as geminiVoiceOf } from './gemini-live/descriptor.js';
import { GEMINI_LIVE_RUNTIME_ID } from './gemini-live/runtime.js';
import { chooseLiveVoice } from './gemini-live/voices.js';
import { createLiveWire, type LiveWire } from './gemini-live/wire.js';
import { XAI_LIVE_MODELS, XAI_LIVE_RUNTIME_ID, XaiLiveSettingsSchema } from './xai-live/descriptor.js';
import { createXaiLiveWire } from './xai-live/wire.js';

/** What the application asks of a live runtime besides the adapter contract. */
export interface LiveRuntimeKind {
  title: string;
  /** The model used when none is set. */
  defaultModel: string;
  /** The voice a call speaks with: the setting, else the character's when it is this provider's, else the default. */
  voiceFor(settings: unknown, character?: { provider?: string; voice?: string }): string;
  /** One connection with the stored settings, for the doctor's voice turn. */
  probe(settings: unknown, apiKey: string): Promise<{ wire: LiveWire; voice: string }>;
}

const KINDS: Readonly<Record<string, LiveRuntimeKind>> = Object.freeze({
  [GEMINI_LIVE_RUNTIME_ID]: {
    title: 'Gemini Live',
    defaultModel: GeminiLiveSettingsSchema.parse({}).model,
    voiceFor: (settings, character) => chooseLiveVoice(GeminiLiveSettingsSchema.parse(settings).voice, character),
    async probe(settings, apiKey) {
      const config = GeminiLiveSettingsSchema.parse(settings);
      return { wire: await createLiveWire({ apiKey, model: config.model }), voice: geminiVoiceOf(config) };
    },
  },
  [XAI_LIVE_RUNTIME_ID]: {
    title: 'xAI live voice',
    defaultModel: XAI_LIVE_MODELS[0],
    voiceFor: (settings) => XaiLiveSettingsSchema.parse(settings).voice,
    async probe(settings, apiKey) {
      const config = XaiLiveSettingsSchema.parse(settings);
      return { wire: createXaiLiveWire({ apiKey, model: config.model }), voice: config.voice };
    },
  },
});

/** The live runtime with this id; undefined for one that runs the conversation in steps. */
export const liveRuntimeKind = (id: string | undefined): LiveRuntimeKind | undefined =>
  id === undefined || !Object.hasOwn(KINDS, id) ? undefined : KINDS[id];
