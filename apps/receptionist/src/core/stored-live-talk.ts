// The Talk page's voice through Gemini Live (PANT-3420): a receptionist set up with a Google key talks by
// voice with no local voice pair and no second account. The key is its own Gemini Live runtime's, or its
// Google model's when that is the model it answers with (the key the wizard's "copy the Google model key"
// answer would copy). The browser's 16 kHz PCM goes straight to Live and Live's 24 kHz answer comes back
// at 16 kHz, on the same route and under the same rules as the LiveKit leg (PANT-3415): operator only,
// nothing recorded, one conversation per socket. The local LiveKit pair stays the choice while it runs.
import type { Secret, TtsAdapter } from '@cardea/conversation';
import { LLM_KEY_SECRET } from '../adapters/llm/descriptor-common.js';
import { googleLlm } from '../adapters/llm/google.js';
import { createGoogleSpeech } from '../adapters/tts/ai-sdk-speech.js';
import { GOOGLE_SPEECH_MAX_CHARS, TTS_GOOGLE_ID } from '../adapters/tts/google.js';
import type { RelayTimers } from '../adapters/voice-runtime/carrier-speech/session.js';
import { type GeminiLiveSettings, GeminiLiveSettingsSchema } from '../adapters/voice-runtime/gemini-live/descriptor.js';
import { downsample } from '../adapters/voice-runtime/gemini-live/meeting.js';
import {
  createGeminiLiveRuntime,
  GEMINI_LIVE_COST_MAPPING,
  GEMINI_LIVE_RUNTIME_ID,
} from '../adapters/voice-runtime/gemini-live/runtime.js';
import type { LiveConnect, PcmMedia } from '../adapters/voice-runtime/gemini-live/session.js';
import { LINE_SPEECH_TIMEOUT_MS } from '../adapters/voice-runtime/gemini-live/tts-lines.js';
import { chooseLiveVoice } from '../adapters/voice-runtime/gemini-live/voices.js';
import { createLiveWire, type LiveWire } from '../adapters/voice-runtime/gemini-live/wire.js';
import { localVoiceContact } from '../adapters/voice-runtime/livekit/local.js';
import type { TalkLeg } from '../adapters/voice-runtime/livekit/phone.js';
import { wavPcm } from '../adapters/voice-runtime/phone-audio.js';
import { readInstalledCharacter } from '../character/store.js';
import { runtimeEventSink } from '../events/index.js';
import { TALK_LIMITS } from '../operations/interactive/talk.js';
import { openReceptionistRuntime, type ReceptionistRuntimeDeps } from './receptionist-runtime.js';

type LiveTalkDeps = Pick<
  ReceptionistRuntimeDeps,
  'home' | 'slug' | 'runtime' | 'registry' | 'settings' | 'live' | 'warn' | 'llm'
>;

/** The Google key and the Live settings a receptionist's Talk page voice uses. */
export interface LiveTalkChoice {
  apiKey: Secret;
  settings: GeminiLiveSettings;
}

/** Test seams: Live's socket and wire, the voice of the fixed lines, the clock. */
export interface LiveTalkSeams {
  connect?: LiveConnect;
  wire?(apiKey: string, model: string): Promise<LiveWire>;
  lines?(apiKey: Secret, voice: string): TtsAdapter;
  timers?: RelayTimers;
  clock?: { now(): number };
}

/**
 * The Live choice for a receptionist's Talk page, or undefined when it has none: it must be ready, and
 * either run on Gemini Live with a key, or answer with the Google model and have that model's key.
 * Reads no key out; the secret stays wrapped.
 */
export async function liveTalkChoice(
  deps: Pick<LiveTalkDeps, 'slug' | 'runtime' | 'registry'>,
): Promise<LiveTalkChoice | undefined> {
  const { slug, runtime, registry } = deps;
  if ((await runtime.access.receptionist(slug))?.state !== 'ready') return undefined;
  const voice = await runtime.choose(slug, 'voice_runtime');
  const live = registry.get(GEMINI_LIVE_RUNTIME_ID);
  if (voice?.adapterId === GEMINI_LIVE_RUNTIME_ID && live) {
    const settings = GeminiLiveSettingsSchema.safeParse(voice.settings ?? {});
    const apiKey = await runtime.access.secretsFor(slug, live).get(LLM_KEY_SECRET);
    if (settings.success && apiKey) return { apiKey, settings: settings.data };
  }
  if ((await runtime.choose(slug, 'llm'))?.adapterId !== googleLlm.id) return undefined;
  const apiKey = await runtime.access.secretsFor(slug, googleLlm).get(LLM_KEY_SECRET);
  return apiKey ? { apiKey, settings: GeminiLiveSettingsSchema.parse({}) } : undefined;
}

/** The receptionist's TTS voice for the fixed lines when it gives WAV, else Gemini TTS with the same key. */
async function lineVoice(deps: LiveTalkDeps, seams: LiveTalkSeams, apiKey: Secret, voice: string) {
  try {
    const tts = await deps.runtime.resolver.get(deps.slug, 'tts');
    if (tts.ok && (tts.instance as TtsAdapter).formats.includes('wav')) return tts.instance as TtsAdapter;
  } catch {
    // Gemini TTS speaks them then.
  }
  return (
    seams.lines?.(apiKey, voice) ??
    createGoogleSpeech({
      id: TTS_GOOGLE_ID,
      model: 'gemini-2.5-flash-preview-tts',
      voice,
      formats: ['wav'],
      maxChars: GOOGLE_SPEECH_MAX_CHARS,
      apiKey,
    })
  );
}

/** A line spoken by a WAV voice, as the 24 kHz PCM a Live session plays. */
function linesAt24k(tts: TtsAdapter) {
  return async (text: string, signal: AbortSignal): Promise<Buffer> => {
    const spoken = await tts.speak({
      text: text.length > tts.maxChars ? text.slice(0, tts.maxChars) : text,
      format: 'wav',
      timeoutMs: LINE_SPEECH_TIMEOUT_MS,
      signal,
    });
    const wav = wavPcm(spoken.audio);
    if (!wav || wav.rate <= 0) throw new Error('the line voice gave audio that is not 16-bit PCM WAV');
    if (wav.rate === 24000) return wav.pcm;
    const out = Buffer.alloc(2 * Math.floor((wav.pcm.length * 12000) / wav.rate));
    for (let i = 0; i < out.length; i += 2)
      out.writeInt16LE(wav.pcm.readInt16LE(2 * Math.floor((i * wav.rate) / 48000)), i);
    return out;
  };
}

const samples = (bytes: Buffer): Int16Array => {
  const pcm = new Int16Array(bytes.length >> 1);
  Buffer.from(pcm.buffer).set(bytes.subarray(0, pcm.byteLength));
  return pcm;
};

/**
 * One Talk page conversation on Gemini Live. `join` opens the receptionist on the local channel for the
 * operator only, nothing recorded, starts the conversation and its Live session, and returns where the
 * operator's audio goes; the socket closing ends the conversation as a hang-up.
 */
export function liveTalkLeg(deps: LiveTalkDeps, choice: LiveTalkChoice, seams: LiveTalkSeams = {}): TalkLeg {
  let bound: (id: string) => void = () => {};
  const session = new Promise<string>((resolve) => {
    bound = resolve;
  });
  let finished: () => void = () => {};
  const ended = new Promise<void>((resolve) => {
    finished = resolve;
  });
  let joined = false;
  const warn = (error: unknown, message: string) => deps.warn?.(error, message);

  return {
    session,
    ended,
    cancel() {
      if (!joined) finished();
    },
    async join(agent, signal, disconnected) {
      joined = true;
      if (signal.aborted) {
        finished();
        throw new Error('The voice conversation was given up');
      }
      const { home, slug } = deps;
      const apiKey = choice.apiKey.reveal();
      const voice = chooseLiveVoice(choice.settings.voice, readInstalledCharacter(home, slug)?.manifest.voice);
      const lines = await lineVoice(deps, seams, choice.apiKey, voice);
      const opened = await openReceptionistRuntime({
        ...deps,
        path: {
          channelId: 'channel.local',
          audience: 'operator_only',
          runtimeId: GEMINI_LIVE_RUNTIME_ID,
          runtimeAudioRecording: false,
          realtime: { costMapping: GEMINI_LIVE_COST_MAPPING },
          speech: () => ({ tts: lines.id }),
        },
        limits: TALK_LIMITS,
        extraSecrets: [apiKey],
      });
      const live = createGeminiLiveRuntime({
        clock: seams.clock ?? { now: () => Date.now() },
        timers: seams.timers ?? {
          setInterval: (fn, ms) => setInterval(fn, ms),
          clearInterval: (handle) => clearInterval(handle as ReturnType<typeof setInterval>),
        },
        voice,
        gate: choice.settings.gate,
        wire: () =>
          (seams.wire ?? ((key, model) => createLiveWire({ apiKey: key, model })))(apiKey, choice.settings.model),
        ...(seams.connect ? { connect: seams.connect } : {}),
      });

      let open = true;
      const closing = new Set<() => void>();
      let send: (pcm: Buffer) => void = () => {};
      const convert = downsample();
      const hangUp = () => {
        if (!open) return;
        open = false;
        for (const cb of closing) cb();
      };
      const media: PcmMedia = {
        onInput(audio) {
          send = audio;
        },
        onClose(cb) {
          closing.add(cb);
        },
        isOpen: () => open,
        close() {
          hangUp();
          disconnected();
        },
        // Live's audio is paced at the pace it plays, so the browser holds at most a moment of it.
        clear() {},
        play(bytes) {
          if (open) agent(samples(convert(samples(bytes))));
        },
        synthesize: linesAt24k(lines),
      };

      let sessionId: string;
      try {
        const contact = localVoiceContact(opened.salt);
        const conversation = await opened.host.begin({
          channelSessionRef: `talk-${slug}-${crypto.randomUUID().slice(0, 8)}`,
          contact,
        });
        sessionId = conversation.sessionId;
        bound(sessionId);
        const done = (async () => {
          try {
            live.bindMedia(sessionId, { socket: media, streamId: sessionId });
            await live.attach({
              sessionId,
              contact,
              // The opening line is a fixed line: said in the line voice, and Live is told it was said.
              conversation: { ...conversation, openingLine: undefined },
              onEvent: deps.live ? runtimeEventSink(deps.live.bus, sessionId) : () => {},
            });
          } catch (error) {
            warn(error, 'a Gemini Live talk could not be attached');
            hangUp();
            await conversation.finish({ by: 'caller_hung_up' });
            return;
          }
          const call = live.session(sessionId);
          if (!call) return;
          if (conversation.openingLine && open) call.speak(conversation.openingLine);
          const end = await call.done;
          await conversation.finish({ by: end.by === 'caller' ? 'caller_hung_up' : 'engine' });
        })();
        signal.addEventListener('abort', hangUp, { once: true });
        if (signal.aborted) hangUp();
        void done
          .catch((error: unknown) => warn(error, 'a Gemini Live talk failed'))
          .finally(async () => {
            hangUp();
            await live.dispose().catch(() => undefined);
            await opened.close().catch(() => undefined);
            finished();
          });
      } catch (error) {
        hangUp();
        await opened.close().catch(() => undefined);
        finished();
        throw error;
      }
      return async (pcm16) => {
        if (open) send(Buffer.from(pcm16.buffer, pcm16.byteOffset, pcm16.byteLength));
      };
    },
  };
}
