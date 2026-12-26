// Talk by voice with the Google key a receptionist already has (PANT-3420): when no local voice pair runs, the
// Talk page's voice is a phone call without the phone. Google writes down what the operator says, the
// receptionist answers on the same text path as a phone line (its approved model, rules, guard and monitor),
// and its own voice reads the answer. So nobody needs a second account to hear it. Gemini Live is not used: it
// answers by itself, and no model of it has passed the safety runs (safety/model-runs.yaml).
//
// The trust rules are the voice route's (PANT-3415); this only makes the leg behind it. It is the operator's own
// path (`operator_only`), nothing is recorded, a forward is simulated, and the conversation is published and
// stored as any other.
import { randomUUID } from 'node:crypto';
import type { Registry, Secret, TtsAdapter } from '@cardea/conversation';
import { LLM_KEY_SECRET } from '../adapters/llm/descriptor-common.js';
import { googleLlm } from '../adapters/llm/google.js';
import { googleListening, googleStt, THINKING_PAUSE_MS } from '../adapters/stt/google.js';
import { createGoogleSpeech } from '../adapters/tts/ai-sdk-speech.js';
import {
  GOOGLE_SPEECH_MAX_CHARS,
  GOOGLE_SPEECH_MODELS,
  GOOGLE_SPEECH_VOICES,
  googleSpeech,
  TTS_GOOGLE_ID,
} from '../adapters/tts/google.js';
import { openaiSpeech } from '../adapters/tts/openai.js';
import {
  CARRIER_SPEECH_RUNTIME_ID,
  createCarrierSpeechRuntime,
} from '../adapters/voice-runtime/carrier-speech/runtime.js';
import { localVoiceContact } from '../adapters/voice-runtime/livekit/local.js';
import type { TalkLeg } from '../adapters/voice-runtime/livekit/phone.js';
import { assistantPresence } from '../assistants/presence.js';
import { LOCAL_CHANNEL_ID } from '../channels/local/adapter.js';
import { browserVoice } from '../channels/local/browser-voice.js';
import { meetingBotVoiceFrom } from '../character/voice.js';
import type { StreamingStt } from '../contracts/meeting.js';
import type { HomePath } from '../home/resolve.js';
import { TALK_LIMITS } from '../operations/interactive/talk.js';
import type { Slug } from '../store/slug.js';
import type { HomeRuntime } from './adapters.js';
import { openReceptionistRuntime, type ReceptionistRuntimeDeps } from './receptionist-runtime.js';

export interface TalkGoogleDeps extends Pick<ReceptionistRuntimeDeps, 'settings' | 'live'> {
  home: HomePath;
  runtime(): HomeRuntime;
  registry: Registry;
  warn(slug: string, error: unknown, message: string): void;
  /** Test seams: who listens, and who speaks. */
  listening?(key: Secret): StreamingStt;
  speech?: TtsAdapter;
}

export interface TalkGoogle {
  /** Whether this receptionist can talk by voice with the Google key it has. Reads no caller data. */
  ready(slug: Slug): Promise<boolean>;
  /** A voice conversation, or with `interview` the setup interview of that name (PANT-3461). */
  leg(slug: Slug, interview?: string): TalkLeg;
  /** Google's speech-to-text alone on the same key, for speaking into a text box (PANT-3517); undefined without a key. */
  listening(slug: Slug): Promise<StreamingStt | undefined>;
  /** Ends every conversation and waits for its record to be written. */
  close(): Promise<void>;
}

const timers = {
  setInterval: (fn: () => void, ms: number) => setInterval(fn, ms),
  clearInterval: (handle: unknown) => clearInterval(handle as ReturnType<typeof setInterval>),
};
const clock = { now: () => Date.now() };

export function createTalkGoogle(deps: TalkGoogleDeps): TalkGoogle {
  const jobs = new Set<Promise<void>>();
  const stops = new Set<() => void>();
  let closed = false;

  /** The Google key that listens: the one given for listening, else the one of the receptionist's Google model. */
  async function keyOf(slug: Slug): Promise<Secret | undefined> {
    const { access } = deps.runtime();
    if ((await access.receptionist(slug))?.state !== 'ready') return undefined;
    return (
      (await access.secretsFor(slug, googleStt).get(LLM_KEY_SECRET)) ??
      (await access.secretsFor(slug, googleLlm).get(LLM_KEY_SECRET))
    );
  }

  /** The receptionist's own voice when it gives WAV; without one, Google's first voice on the same key. */
  async function voiceOf(slug: Slug, key: Secret, assistant?: string): Promise<TtsAdapter> {
    if (deps.speech) return deps.speech;
    const runtime = deps.runtime();
    // A speech adapter can be constructed without a key and fail only on its first word.
    for (const pick of assistant === undefined ? [undefined] : [assistant, undefined]) {
      const own = await runtime.speech(slug, pick);
      if (!own.ok) continue;
      const tts = own.instance as TtsAdapter;
      if (!tts.formats.includes('wav')) continue;
      const provider = [googleSpeech, openaiSpeech].find((adapter) => adapter.id === tts.id);
      if (!provider || (await runtime.access.secretsFor(slug, provider).get(LLM_KEY_SECRET))) return tts;
      if (tts.id === TTS_GOOGLE_ID) break;
    }
    // Google Talk can speak on its listening key even without a separate TTS key.
    const voice =
      assistant === undefined
        ? undefined
        : meetingBotVoiceFrom((await assistantPresence(deps.home, slug, assistant))?.voice);
    return createGoogleSpeech({
      id: TTS_GOOGLE_ID,
      model: voice?.modelName ?? GOOGLE_SPEECH_MODELS[0],
      voice: voice?.voiceName ?? GOOGLE_SPEECH_VOICES[0],
      formats: ['wav'],
      maxChars: GOOGLE_SPEECH_MAX_CHARS,
      apiKey: key,
    });
  }

  function leg(slug: Slug, interview?: string): TalkLeg {
    let bound: (sessionId: string) => void = () => {};
    let finished: () => void = () => {};
    const session = new Promise<string>((resolve) => {
      bound = resolve;
    });
    const ended = new Promise<void>((resolve) => {
      finished = resolve;
    });
    const stopping = new AbortController();
    const cancel = () => stopping.abort();
    void ended.then(() => stops.delete(cancel));
    return {
      session,
      ended,
      cancel,
      async join(agent, signal, disconnected) {
        if (closed) throw new Error('Cardea is stopping');
        stops.add(cancel);
        signal.addEventListener('abort', cancel, { once: true });
        const page = { play: agent, gone: stopping.signal, close: disconnected };
        // Nothing the operator says before the receptionist is ready is kept: the page sends once it is told so.
        const ears: { push?(pcm: Int16Array): void } = {};
        const job = converse(slug, page, ears, bound, interview)
          .catch((error: unknown) => {
            deps.warn(slug, error, 'a voice conversation from the Talk page failed');
          })
          .finally(finished);
        jobs.add(job);
        void job.then(() => jobs.delete(job));
        return async (pcm) => ears.push?.(pcm);
      },
    };
  }

  async function converse(
    slug: Slug,
    page: { play(pcm: Int16Array): void; gone: AbortSignal; close(): void },
    ears: { push?(pcm: Int16Array): void },
    bound: (sessionId: string) => void,
    interview?: string,
  ): Promise<void> {
    const key = await keyOf(slug);
    if (key === undefined) throw new Error('no Google key for a voice conversation');
    // Usage accounting and playback share the same resolution for this call.
    let selected: Promise<TtsAdapter> | undefined;
    const speechFor = (assistant?: string) => (selected ??= voiceOf(slug, key, assistant));
    if (page.gone.aborted) return;
    const runtime = createCarrierSpeechRuntime({
      clock,
      timers,
      interruptible: true,
      log: { warn: (fields, message) => deps.warn(slug, fields.err ?? message, message) },
    });
    const opened = await openReceptionistRuntime({
      home: deps.home,
      slug,
      runtime: deps.runtime(),
      registry: deps.registry,
      settings: deps.settings,
      path: {
        channelId: LOCAL_CHANNEL_ID,
        audience: 'operator_only',
        runtimeId: CARRIER_SPEECH_RUNTIME_ID,
        runtimeAudioRecording: false,
        speech: async (assistant) => ({ stt: googleStt.id, tts: (await speechFor(assistant)).id }),
      },
      limits: TALK_LIMITS,
      extraSecrets: [key.reveal()],
      ...(deps.live === undefined ? {} : { live: deps.live }),
      warn: (error, message) => deps.warn(slug, error, message),
    });
    try {
      if (page.gone.aborted) return;
      const contact = localVoiceContact(opened.salt);
      const conversation = await opened.host.begin({
        channelSessionRef: `talk-${slug}-${randomUUID()}`,
        contact,
        practice: true,
        ...(interview === undefined ? {} : { intake: interview }),
      });
      const { sessionId } = conversation;
      const speech = await speechFor(conversation.answeringAssistant).catch(async (error) => {
        await conversation.finish({ by: 'caller_hung_up' });
        throw error;
      });
      const voice = browserVoice({
        sessionId,
        listening:
          deps.listening?.(key) ??
          googleListening(key, undefined, interview === undefined ? undefined : THINKING_PAUSE_MS),
        speech,
        ...page,
        clock,
        timers,
        failed: (error) => deps.warn(slug, error, 'the voice of a Talk page conversation failed'),
      });
      runtime.bindSocket(sessionId, voice.relay);
      try {
        await runtime.attach({ sessionId, contact, conversation, onEvent: () => {} });
      } catch (error) {
        voice.stop();
        await conversation.finish({ by: 'caller_hung_up' });
        throw error;
      }
      const session = runtime.session(sessionId);
      if (session && voice.relay.isOpen()) {
        ears.push = voice.heard;
        bound(sessionId);
        if (conversation.openingLine) session.speak(conversation.openingLine);
        const end = await session.done;
        await conversation.finish({ by: end.by === 'caller' ? 'caller_hung_up' : 'engine' });
        // The last line is heard to its end before the page is told the conversation is over.
        await voice.finished;
      } else await conversation.finish({ by: 'caller_hung_up' });
    } finally {
      await runtime.dispose();
      await opened.close();
    }
  }

  return {
    async ready(slug) {
      if (closed) return false;
      try {
        return (await keyOf(slug)) !== undefined;
      } catch (error) {
        deps.warn(slug, error, 'could not check whether the Talk page can talk by voice');
        return false;
      }
    },
    leg,
    async listening(slug) {
      if (closed) return undefined;
      const key = await keyOf(slug);
      if (key === undefined) return undefined;
      // Somebody dictating stops to think, as in a setup interview.
      return deps.listening?.(key) ?? googleListening(key, undefined, THINKING_PAUSE_MS);
    },
    async close() {
      closed = true;
      for (const stop of stops) stop();
      await Promise.all(jobs);
    },
  };
}
