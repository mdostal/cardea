// PANT-2511, 2 to 4: `tts.openai` over the real provider package and a faked provider.
import { speechFormatOf, type TtsError } from '@cardea/conversation';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { openaiSpeech, SPEECH_MAX_CHARS } from '../../../src/adapters/tts/openai.js';
import { AUDIO, fakeSpeech, SPEECH_KEY, saying, voiceOver } from '../../support/fake-speech.js';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const failure = (speaking: Promise<unknown>): Promise<TtsError> =>
  speaking.then(
    () => {
      throw new Error('it was spoken');
    },
    (error: unknown) => error as TtsError,
  );

describe('tts.openai', () => {
  it('a sentence comes back as MP3', async () => {
    const fake = fakeSpeech();
    const spoken = await voiceOver(fake).speak(saying());
    expect(spoken).toEqual({ format: 'mp3', audio: AUDIO.mp3 });
    expect(speechFormatOf(spoken.audio)).toBe('mp3');
    // One request: the text, the voice, the model and the format, and nothing about the receptionist.
    expect(fake.requests).toEqual([
      {
        url: 'https://api.openai.com/v1/audio/speech',
        authorization: `Bearer ${SPEECH_KEY}`,
        body: { model: 'gpt-4o-mini-tts', input: 'Thanks for waiting.', voice: 'coral', response_format: 'mp3' },
      },
    ]);
  });

  it('what cannot be spoken is refused before any request', async () => {
    const fake = fakeSpeech();
    const voice = voiceOver(fake);
    const long = `MARKER-TEXT ${'a'.repeat(SPEECH_MAX_CHARS)}`;
    expect(await failure(voice.speak(saying({ text: long })))).toMatchObject({ name: 'TtsError', kind: 'too_long' });
    expect(await failure(voice.speak(saying({ text: '  ' })))).toMatchObject({ kind: 'empty_text' });
    // Without a key it does not fall back to one in the environment.
    vi.stubEnv('OPENAI_API_KEY', 'test-key-of-something-else');
    expect(await failure(voiceOver(fake, { key: null }).speak(saying()))).toMatchObject({ kind: 'auth' });
    expect(fake.requests).toEqual([]);
  });

  it('a failure that may pass is tried again twice, any other not at all', async () => {
    const run = async (...answers: Parameters<typeof fakeSpeech>) => {
      const fake = fakeSpeech(...answers);
      const outcome = await voiceOver(fake)
        .speak(saying())
        .then(
          () => 'spoken',
          (error: TtsError) => error.kind,
        );
      return [outcome, fake.requests.length];
    };
    expect(await run(503, 'lost')).toEqual(['spoken', 3]);
    expect(await run(429)).toEqual(['spoken', 2]);
    expect(await run(500, 502, 503)).toEqual(['unavailable', 3]);
    expect(await run('lost', 'lost', 'lost')).toEqual(['unavailable', 3]);
    expect(await run(429, 429, 429)).toEqual(['rate_limit', 3]);
    for (const status of [401, 403]) expect(await run(status)).toEqual(['auth', 1]);
    for (const status of [400, 404]) expect(await run(status)).toEqual(['refused', 1]);
    // An answer that is not the audio asked for is no audio at all.
    expect(await run(AUDIO.wav as Uint8Array<ArrayBuffer>)).toEqual(['invalid_output', 1]);
    expect(await run(new Uint8Array(0))).toEqual(['invalid_output', 1]);
  });

  it('a caller that goes, or the time limit, ends the request and the waiting', async () => {
    const asking = new AbortController();
    const silent = fakeSpeech('silent');
    const speaking = failure(voiceOver(silent).speak(saying({ signal: asking.signal })));
    await expect.poll(() => silent.requests.length).toBe(1);
    asking.abort();
    expect(await speaking).toMatchObject({ kind: 'cancelled' });
    expect([silent.cut, silent.requests.length]).toEqual([1, 1]);

    const waiting = new AbortController();
    const busy = fakeSpeech(503);
    const paused = failure(voiceOver(busy, { retryDelaysMs: [60_000] }).speak(saying({ signal: waiting.signal })));
    await expect.poll(() => busy.requests.length).toBe(1);
    waiting.abort();
    expect(await paused).toMatchObject({ kind: 'cancelled' });
    expect(busy.requests.length).toBe(1);

    // The limit covers the whole call: the request, and the wait before another one.
    const slow = fakeSpeech('silent');
    expect(await failure(voiceOver(slow).speak(saying({ timeoutMs: 30 })))).toMatchObject({ kind: 'timeout' });
    expect([slow.cut, slow.requests.length]).toEqual([1, 1]);
    const late = voiceOver(fakeSpeech(503), { retryDelaysMs: [60_000] });
    expect(await failure(late.speak(saying({ timeoutMs: 200 })))).toMatchObject({ kind: 'timeout' });
  });

  it('a failure names neither the key, the text nor what the provider wrote', async () => {
    for (const answer of [401, 400, 'lost', AUDIO.wav as Uint8Array<ArrayBuffer>] as const) {
      const fake = fakeSpeech(answer, answer, answer);
      const error = await failure(voiceOver(fake).speak(saying({ text: 'MARKER-TEXT' })));
      expect(error.name).toBe('TtsError');
      for (const shown of [error.message, String(error.stack), JSON.stringify(error)]) {
        expect(shown).not.toMatch(/MARKER|Incorrect API key/);
      }
      expect(error.cause).toBeUndefined();
    }
  });

  it('the doctor is offline and says how to enter the key', async () => {
    const reach = vi.fn();
    vi.stubGlobal('fetch', reach);
    const doctor = (set: boolean) =>
      openaiSpeech.doctor({
        scopeId: 'studio',
        displayName: 'Example Studio',
        dir: 'unused',
        hasSecret: async () => set,
        env: () => undefined,
      });
    expect(await doctor(true)).toEqual([{ level: 'ok', message: 'tts.openai: API key is set' }]);
    expect(await doctor(false)).toEqual([
      expect.objectContaining({ level: 'fail', fix: expect.stringContaining('cardea settings wizard studio tts') }),
    ]);
    expect(reach).not.toHaveBeenCalled();
  });
});
