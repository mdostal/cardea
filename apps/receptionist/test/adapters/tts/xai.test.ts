// PANT-3625: `tts.xai` over a faked provider. The shared contract is held by the conformance suite.
import { Secret, type TtsError } from '@cardea/conversation';
import { ttsConformance } from '@cardea/conversation/testing';
import * as vitest from 'vitest';
import { describe, expect, it } from 'vitest';
import { createXaiSpeech } from '../../../src/adapters/tts/ai-sdk-speech.js';
import { TTS_XAI_ID, XAI_VOICES, XaiSpeechSettingsSchema, xaiSpeech } from '../../../src/adapters/tts/xai.js';
import { ttsAdapterIdForProvider } from '../../../src/character/voice.js';
import { AUDIO, SPEECH_KEY, saying } from '../../support/fake-speech.js';

type Sent = { url: string; authorization: string | null; body: Record<string, unknown> };

/** Answers with audio of the codec asked for, or with `status`; raw samples come in the pieces given. */
function provider({ status = 200, pieces = [[1, 2, 3], [4]] }: { status?: number; pieces?: number[][] } = {}) {
  const sent: Sent[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    sent.push({ url, authorization: new Headers(init.headers).get('authorization'), body });
    if (init.signal?.aborted) throw init.signal.reason;
    if (status !== 200) return new Response(`bad key ${SPEECH_KEY}`, { status });
    const { codec } = body.output_format as { codec: string };
    if (codec !== 'pcm') return new Response(AUDIO[codec]);
    return new Response(
      new ReadableStream({
        start(out) {
          for (const piece of pieces) out.enqueue(Uint8Array.from(piece));
          out.close();
        },
      }),
    );
  }) as unknown as typeof fetch;
  return { sent, fetchImpl };
}

const voice = (fetchImpl: typeof fetch, apiKey: Secret | undefined = Secret.of(SPEECH_KEY)) =>
  createXaiSpeech({
    id: TTS_XAI_ID,
    voice: 'Ara',
    formats: ['mp3', 'wav'],
    maxChars: 2000,
    apiKey,
    fetchImpl,
    retryDelaysMs: [1],
  });

ttsConformance({ id: TTS_XAI_ID, create: async () => voice(provider().fetchImpl) }, vitest);

describe('tts.xai', () => {
  it('asks for the text in the voice, and sends nothing about the receptionist', async () => {
    const { sent, fetchImpl } = provider();
    expect(await voice(fetchImpl).speak(saying())).toEqual({ format: 'mp3', audio: AUDIO.mp3 });
    expect(sent).toEqual([
      {
        url: 'https://api.x.ai/v1/tts',
        authorization: `Bearer ${SPEECH_KEY}`,
        body: {
          text: 'Thanks for waiting.',
          voice_id: 'ara',
          language: 'auto',
          output_format: { codec: 'mp3', sample_rate: 24_000 },
        },
      },
    ]);
  });

  it('gives the sound as it is made, in whole samples', async () => {
    const { sent, fetchImpl } = provider({ pieces: [[1, 2, 3], [4], [5, 6, 7]] });
    const heard: number[][] = [];
    for await (const bytes of voice(fetchImpl).stream?.(saying()) ?? []) heard.push([...bytes]);
    expect(heard).toEqual([
      [1, 2],
      [3, 4],
      [5, 6],
    ]);
    expect(sent[0]?.body).toMatchObject({ output_format: { codec: 'pcm' }, optimize_streaming_latency: 1 });
  });

  it('a refusal says why without the key or what the provider wrote', async () => {
    const adapter = voice(provider({ status: 401 }).fetchImpl);
    const stream = async () => {
      for await (const _ of adapter.stream?.(saying()) ?? []);
    };
    for (const spoken of [adapter.speak(saying()), stream()]) {
      const error = (await spoken.catch((one: unknown) => one)) as TtsError;
      expect(error).toMatchObject({ name: 'TtsError', kind: 'auth' });
      expect(String(error.stack)).not.toContain(SPEECH_KEY);
    }
  });

  it('says nothing without a key', async () => {
    const { sent, fetchImpl } = provider();
    const adapter = createXaiSpeech({
      id: TTS_XAI_ID,
      voice: 'Ara',
      formats: ['wav'],
      maxChars: 10,
      apiKey: undefined,
      fetchImpl,
    });
    await expect(adapter.speak(saying({ text: 'Hello.', format: 'wav' }))).rejects.toMatchObject({ kind: 'auth' });
    expect(sent).toEqual([]);
  });

  it('is chosen by a character that names xai, with a voice from its list', () => {
    expect(ttsAdapterIdForProvider('xAI')).toBe(TTS_XAI_ID);
    expect(XaiSpeechSettingsSchema.parse({})).toEqual({ voice: 'Ara' });
    expect(XaiSpeechSettingsSchema.safeParse({ voice: 'Nobody' }).success).toBe(false);
    expect(xaiSpeech.voices().map(({ name }) => name)).toEqual([...XAI_VOICES]);
  });
});
