// The `stt.google` descriptor (PANT-3672): a phone call heard with the Google transcription that meetings and the
// Talk page use, on the key of the receptionist's Google model or one of its own. No audio, text, key or provider
// message reaches an error or a log.
import {
  type AdapterDescriptor,
  type DoctorContext,
  type DoctorFinding,
  type ListenRequest,
  type Scope,
  type Secret,
  type SttAdapter,
  SttError,
  type SttErrorKind,
  type WizardStep,
} from '@cardea/conversation';
import { z } from 'zod';
import { mulawToLinear } from '../../speech/telephone-audio.js';
import { LLM_KEY_SECRET } from '../llm/descriptor-common.js';
import { googleKeyGuide } from '../provider-guides.js';
import { GOOGLE_TTS_REUSE_FIELD } from '../tts/google.js';
import { GOOGLE_HELD_MS, googleListening, googleStt, isVoice } from './google.js';

/** Audio held before Google takes it, in bytes: half a minute of a phone line as 16-bit samples. */
export const GOOGLE_MAX_BUFFERED_BYTES = GOOGLE_HELD_MS * 8 * 2;
/** Google ends a transcription after ten minutes, so a longer call moves to a new one in a pause after this long. */
const RENEW_AFTER_MS = 8 * 60_000;
/** Without a pause by then it moves anyway. */
const RENEW_GRACE_MS = 90_000;
/** Silence this long, with nothing left to write down, is a pause to move in. */
const RENEW_PAUSE_MS = 1000;

/** 8-bit mu-law or 16-bit little-endian PCM as samples. */
function samplesOf(bytes: Uint8Array, encoding: ListenRequest['encoding']): Int16Array {
  if (encoding === 'mulaw') return Int16Array.from(bytes, mulawToLinear);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return Int16Array.from({ length: bytes.length >> 1 }, (_, i) => view.getInt16(i * 2, true));
}

export interface GoogleListenerOptions {
  apiKey: Secret | undefined;
  /** The streaming endpoint; a test points it at a loopback server. */
  url?: string;
  /** How much of a call one transcription hears; a test makes it short. */
  renewAfterMs?: number;
}

/** Google's live transcription as an `SttAdapter`. */
export function createGoogleListener(opts: GoogleListenerOptions): SttAdapter {
  const refuse = (kind: SttErrorKind) => new SttError(kind, `${googleStt.id}: ${kind}`);
  const renewAfter = opts.renewAfterMs ?? RENEW_AFTER_MS;
  return Object.freeze({
    id: googleStt.id,
    encodings: Object.freeze(['mulaw', 'pcm16'] as const),
    maxBufferedBytes: GOOGLE_MAX_BUFFERED_BYTES,
    listen(req: ListenRequest) {
      if (req.encoding !== 'mulaw' && req.encoding !== 'pcm16') throw refuse('unsupported_audio');
      if (req.signal.aborted) throw refuse('cancelled');
      if (opts.apiKey === undefined) throw refuse('auth');
      const start = googleListening(opts.apiKey, opts.url, req.endpointingMs, [], req.sampleRate);
      let stopped = false;
      /** Words were guessed at that no final phrase has closed yet. */
      let unfinished = false;
      let heardMs = 0;
      let silentMs = 0;
      const stop = () => {
        if (stopped) return;
        stopped = true;
        req.signal.removeEventListener('abort', stop);
        ears.close();
      };
      const open = () =>
        start(
          (text) => {
            unfinished = false;
            if (!stopped) req.onPhrase({ text, final: true });
          },
          (kind = 'unavailable') => {
            if (stopped) return;
            stop();
            req.onError(refuse(kind));
          },
          (words) => {
            if (stopped || !words) return;
            unfinished = true;
            req.onPhrase({ text: words, final: false });
          },
          (words) => {
            if (!stopped) req.onPhrase({ text: words, final: false, quiet: true });
          },
        );
      let ears = open();
      req.signal.addEventListener('abort', stop, { once: true });
      return {
        audio(bytes: Uint8Array) {
          if (stopped) return;
          const samples = samplesOf(bytes, req.encoding);
          const ms = (samples.length * 1000) / req.sampleRate;
          silentMs = isVoice(samples) ? 0 : silentMs + ms;
          const pause = silentMs >= RENEW_PAUSE_MS && !unfinished;
          if (heardMs >= renewAfter && (pause || heardMs >= renewAfter + RENEW_GRACE_MS)) {
            ears.close();
            ears = open();
            heardMs = 0;
            unfinished = false;
          }
          heardMs += ms;
          ears.push(samples);
        },
        close: stop,
      };
    },
  });
}

export const GoogleListenerSettingsSchema = z.strictObject({});

const STEPS: readonly WizardStep[] = Object.freeze([
  {
    id: 'reuse',
    title: 'Google API key for listening',
    help: [
      'Turns what callers say on a Plivo line into text. What callers say is sent to Google, which charges for it.',
      'If this receptionist already uses a Google Gemini model, answer yes to copy that key. Otherwise you paste one next.',
    ].join('\n'),
    fields: [{ name: GOOGLE_TTS_REUSE_FIELD, label: 'Copy the Google model key', kind: 'boolean', required: true }],
  },
  {
    id: 'api_key',
    title: 'Google API key',
    help: 'Create a key at https://aistudio.google.com/apikey and paste it here. It is stored in this receptionist’s secrets, never in settings, and is not shown again.',
    fields: [{ name: LLM_KEY_SECRET, label: 'API key', kind: 'secret', required: true }],
    when: (answers) => answers[GOOGLE_TTS_REUSE_FIELD] === false,
  },
]);

export const googleListener: AdapterDescriptor<'stt'> = Object.freeze({
  descriptorVersion: 1,
  id: googleStt.id,
  capability: 'stt',
  title: 'Google speech to text',
  summary: 'Turns what callers say on a Plivo line into text with Google, on the key of your Google model.',
  firstParty: true,
  settingsVersion: 1,
  settingsSchema: GoogleListenerSettingsSchema,
  secrets: Object.freeze([...googleStt.secrets]),
  guide: googleKeyGuide(LLM_KEY_SECRET),
  wizardSteps: STEPS,
  async doctor(ctx: DoctorContext): Promise<DoctorFinding[]> {
    if (await ctx.hasSecret(LLM_KEY_SECRET)) return [{ level: 'ok', message: `${googleStt.id}: API key is set` }];
    return [
      {
        level: 'fail',
        message: `${googleStt.id}: no API key is set`,
        fix: `Run \`cardea settings wizard ${ctx.scopeId} stt\` and enter a Google API key, or copy the model's.`,
      },
    ];
  },
  async create(scope: Scope, settings: unknown): Promise<SttAdapter> {
    GoogleListenerSettingsSchema.parse(settings ?? {});
    return createGoogleListener({ apiKey: await scope.secrets.get(LLM_KEY_SECRET) });
  },
});
