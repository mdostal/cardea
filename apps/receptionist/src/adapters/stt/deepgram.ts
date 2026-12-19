// The `stt.deepgram` descriptor (PANT-2932): a caller's speech to text with Deepgram's streaming API and the
// operator's own key. The listener a Plivo line used before, moved behind the `stt` port unchanged: nova-3,
// interim results, 400 ms endpointing. No audio, text, key or provider message reaches an error or a log.
import {
  type AdapterDescriptor,
  type DoctorContext,
  type DoctorFinding,
  type Scope,
  type Secret,
  type SttAdapter,
  type SttEncoding,
  SttError,
  type SttErrorKind,
  type WizardStep,
} from '@cardea/conversation';
import WebSocket from 'ws';
import { z } from 'zod';

export const STT_DEEPGRAM_ID = 'stt.deepgram';
export const DEEPGRAM_KEY_SECRET = 'DEEPGRAM_API_KEY';
export const DEEPGRAM_LISTEN_URL = 'wss://api.deepgram.com/v1/listen';
export const DEEPGRAM_MODEL = 'nova-3';
/** The silence that ends a phrase on a phone line, in milliseconds. */
export const DEEPGRAM_ENDPOINTING_MS = 400;
/** Audio held while the socket opens, or waiting in it, before the stream ends with `overflow`. */
export const DEEPGRAM_MAX_BUFFERED_BYTES = 64_000;
/** The longest phrase kept before it ends; a caller's sentence is far shorter. */
const MAX_PHRASE_CHARS = 3000;

const ENCODINGS: Readonly<Record<SttEncoding, string>> = { mulaw: 'mulaw', pcm16: 'linear16' };

export const DeepgramListenerSettingsSchema = z.strictObject({});

export interface DeepgramListenerOptions {
  apiKey: Secret | undefined;
  /** The streaming endpoint; a test points it at a loopback server. */
  url?: string;
}

/** Deepgram's streaming recognition as an `SttAdapter`. */
export function createDeepgramListener(opts: DeepgramListenerOptions): SttAdapter {
  const refuse = (kind: SttErrorKind) => new SttError(kind, `${STT_DEEPGRAM_ID}: ${kind}`);
  return Object.freeze({
    id: STT_DEEPGRAM_ID,
    encodings: Object.freeze(['mulaw', 'pcm16'] as const),
    maxBufferedBytes: DEEPGRAM_MAX_BUFFERED_BYTES,
    listen(req) {
      if (!Object.hasOwn(ENCODINGS, req.encoding)) throw refuse('unsupported_audio');
      if (req.signal.aborted) throw refuse('cancelled');
      if (opts.apiKey === undefined) throw refuse('auth');
      const query = new URLSearchParams({
        model: DEEPGRAM_MODEL,
        encoding: ENCODINGS[req.encoding],
        sample_rate: String(req.sampleRate),
        channels: '1',
        interim_results: 'true',
        endpointing: String(req.endpointingMs ?? DEEPGRAM_ENDPOINTING_MS),
      });
      const ws = new WebSocket(`${opts.url ?? DEEPGRAM_LISTEN_URL}?${query}`, {
        headers: { Authorization: `Token ${opts.apiKey.reveal()}` },
        handshakeTimeout: 8000,
        maxPayload: 262144,
      });
      let pending: Uint8Array[] = [];
      let size = 0;
      let stopped = false;
      let phrase = '';
      const stop = () => {
        if (stopped) return;
        stopped = true;
        req.signal.removeEventListener('abort', stop);
        ws.terminate();
      };
      const fail = (kind: SttErrorKind) => {
        if (stopped) return;
        stop();
        req.onError(refuse(kind));
      };
      req.signal.addEventListener('abort', stop, { once: true });
      ws.on('unexpected-response', (_request, response) => {
        const status = response.statusCode ?? 0;
        fail(status === 401 || status === 403 ? 'auth' : status === 429 ? 'rate_limit' : 'unavailable');
      });
      ws.on('open', () => {
        if (stopped) return;
        for (const bytes of pending) ws.send(bytes);
        pending = [];
      });
      ws.on('message', (data) => {
        if (stopped) return;
        try {
          const result = JSON.parse(data.toString());
          if (result.type !== 'Results') return;
          const text = result.channel.alternatives[0].transcript;
          if (typeof text !== 'string') return fail('invalid_output');
          if (result.is_final) phrase = `${phrase} ${text}`.trim();
          if (phrase.length > MAX_PHRASE_CHARS) return fail('invalid_output');
          if (result.speech_final && phrase) {
            const final = phrase;
            phrase = '';
            req.onPhrase({ text: final, final: true });
          } else if (text) req.onPhrase({ text, final: false });
        } catch {
          fail('invalid_output');
        }
      });
      ws.on('error', () => fail('unavailable'));
      ws.on('close', () => fail('unavailable'));
      return {
        audio(bytes) {
          if (stopped) return;
          if (ws.readyState === WebSocket.CONNECTING) {
            size += bytes.length;
            if (size > DEEPGRAM_MAX_BUFFERED_BYTES) return fail('overflow');
            pending.push(bytes);
          } else if (ws.readyState !== WebSocket.OPEN) fail('unavailable');
          else if (ws.bufferedAmount + bytes.length > DEEPGRAM_MAX_BUFFERED_BYTES) fail('overflow');
          else ws.send(bytes);
        },
        close: stop,
      };
    },
  });
}

const STEPS: readonly WizardStep[] = Object.freeze([
  {
    id: 'api_key',
    title: 'Deepgram API key',
    help: [
      'Turns what callers say on a Plivo line into text, and speaks the replies when no voice is set.',
      'Create a key at https://console.deepgram.com and paste it here. It is stored in this receptionist’s',
      'secrets, never in settings, and is not shown again. What callers say is sent to Deepgram, which charges for it.',
    ].join('\n'),
    fields: [{ name: DEEPGRAM_KEY_SECRET, label: 'Deepgram API key', kind: 'secret', required: true }],
  },
]);

export const deepgramListener: AdapterDescriptor<'stt'> = Object.freeze({
  descriptorVersion: 1,
  id: STT_DEEPGRAM_ID,
  capability: 'stt',
  title: 'Deepgram speech to text',
  summary: 'Turns what callers say on a Plivo line into text with Deepgram and your own key.',
  firstParty: true,
  settingsVersion: 1,
  settingsSchema: DeepgramListenerSettingsSchema,
  secrets: Object.freeze([
    {
      name: DEEPGRAM_KEY_SECRET,
      purpose: 'Deepgram API key used to hear callers on a Plivo line',
      required: true,
      receptionistOnly: true,
    },
  ]),
  wizardSteps: STEPS,
  async doctor(ctx: DoctorContext): Promise<DoctorFinding[]> {
    if (await ctx.hasSecret(DEEPGRAM_KEY_SECRET))
      return [{ level: 'ok', message: `${STT_DEEPGRAM_ID}: API key is set` }];
    return [
      {
        level: 'fail',
        message: `${STT_DEEPGRAM_ID}: no API key is set`,
        fix: `Run \`cardea settings wizard ${ctx.scopeId} stt\` and enter a Deepgram API key.`,
      },
    ];
  },
  async create(scope: Scope, settings: unknown): Promise<SttAdapter> {
    DeepgramListenerSettingsSchema.parse(settings ?? {});
    return createDeepgramListener({ apiKey: await scope.secrets.get(DEEPGRAM_KEY_SECRET) });
  },
});
