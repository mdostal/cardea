// A stand-in for the speech provider (PANT-2511): answers the one request `tts.openai` sends, in
// process. It remembers every request, and its refusals echo the key, as some providers do.
import { Secret, type SpeechRequest, type TtsAdapter } from '@cardea/conversation';
import { createOpenAiSpeech } from '../../src/adapters/tts/ai-sdk-speech.js';
import { SPEECH_MAX_CHARS, TTS_OPENAI_ID } from '../../src/adapters/tts/openai.js';

export const SPEECH_KEY = 'test-speech-key-MARKER-91c2';

const text = (value: string) => [...value].map((char) => char.charCodeAt(0));
/** The start of a real file of each format, with a few bytes of it. */
export const AUDIO: Readonly<Record<string, Uint8Array<ArrayBuffer>>> = {
  mp3: Uint8Array.from([0xff, 0xf3, 0x84, 0xc4, 1, 2, 3, 4]),
  wav: Uint8Array.from([...text('RIFF'), 44, 0, 0, 0, ...text('WAVEfmt '), 16, 0, 0, 0]),
};

export interface SentSpeech {
  url: string;
  authorization: string | null;
  body: Record<string, unknown>;
}

/** How the provider meets one request: a status to refuse with, audio of its own, a lost line or silence. */
export type SpeechAnswer = 'audio' | 'lost' | 'silent' | number | Uint8Array<ArrayBuffer>;

export interface FakeSpeech {
  fetch: typeof fetch;
  requests: SentSpeech[];
  /** Requests whose signal ended them. */
  cut: number;
}

/** Answers the requests with `answers` in order, then with audio. */
export function fakeSpeech(...answers: SpeechAnswer[]): FakeSpeech {
  const fake: FakeSpeech = {
    requests: [],
    cut: 0,
    fetch: (async (url: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      fake.requests.push({ url: String(url), authorization: new Headers(init?.headers).get('authorization'), body });
      const answer = answers.shift() ?? 'audio';
      if (answer === 'lost') throw new TypeError(`fetch failed for ${SPEECH_KEY}`);
      if (answer === 'silent') {
        return new Promise<Response>((_resolve, reject) => {
          const cut = () => {
            fake.cut += 1;
            reject(init?.signal?.reason);
          };
          init?.signal?.addEventListener('abort', cut, { once: true });
        });
      }
      if (typeof answer === 'number') {
        const message = `Incorrect API key provided: ${SPEECH_KEY}`;
        return new Response(JSON.stringify({ error: { message, type: 'x', code: 'x' } }), {
          status: answer,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response(answer === 'audio' ? AUDIO[String(body.response_format)] : answer, {
        headers: { 'content-type': 'audio/mpeg' },
      });
    }) as typeof fetch,
  };
  return fake;
}

/** The adapter's own voice over `fake`, with short waits between attempts. */
export function voiceOver(fake: FakeSpeech, overrides: { key?: null; retryDelaysMs?: number[] } = {}): TtsAdapter {
  return createOpenAiSpeech({
    id: TTS_OPENAI_ID,
    model: 'gpt-4o-mini-tts',
    voice: 'coral',
    formats: ['mp3', 'wav'],
    maxChars: SPEECH_MAX_CHARS,
    apiKey: overrides.key === null ? undefined : Secret.of(SPEECH_KEY),
    fetchImpl: fake.fetch,
    retryDelaysMs: overrides.retryDelaysMs ?? [1, 1],
  });
}

export const saying = (overrides: Partial<SpeechRequest> = {}): SpeechRequest => ({
  text: 'Thanks for waiting.',
  format: 'mp3',
  timeoutMs: 10_000,
  signal: new AbortController().signal,
  ...overrides,
});
