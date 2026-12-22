// Google speech heard while it is still being made: samples in order, whole ones only, and the one kind of error.
import { Secret, type TtsAdapter, type TtsError } from '@cardea/conversation';
import { expect, it, vi } from 'vitest';
import { createGoogleSpeech } from '../../../src/adapters/tts/ai-sdk-speech.js';

const event = (bytes: Buffer, mimeType = 'audio/l16;rate=24000;channels=1') =>
  `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ inlineData: { mimeType, data: bytes.toString('base64') } }] } }] })}\r\n\r\n`;
const body = (...pieces: string[]) =>
  new ReadableStream<Uint8Array>({
    start(controller) {
      for (const piece of pieces) controller.enqueue(new TextEncoder().encode(piece));
      controller.close();
    },
  });

function voice(
  answer: () => Response | Promise<Response>,
  model = 'gemini-3.8-flash-tts',
  key: string | null = 'test-key',
) {
  const fetchImpl = vi.fn(async (..._args: Parameters<typeof fetch>) => answer());
  const adapter = createGoogleSpeech({
    id: 'tts.google',
    model,
    voice: 'Puck',
    instructions: 'Warm and calm',
    formats: ['wav'],
    maxChars: 100,
    apiKey: key === null ? undefined : Secret.of(key),
    fetchImpl,
  });
  return { adapter, fetchImpl };
}
async function hear(adapter: TtsAdapter, text = 'Hello there.', signal = new AbortController().signal) {
  const heard: Buffer[] = [];
  for await (const samples of adapter.stream?.({ text, signal, timeoutMs: 5000 }) ?? [])
    heard.push(Buffer.from(samples));
  return heard;
}
const kind = (listening: Promise<unknown>) =>
  listening.then(
    () => 'heard',
    (error: TtsError) => `${error.name}:${error.kind}`,
  );

it('gives whole samples in order, however the network cuts them', async () => {
  const text = event(Buffer.from([1, 2, 3])) + event(Buffer.from([4, 5, 6, 7])) + event(Buffer.from([8]));
  const { adapter, fetchImpl } = voice(
    () => new Response(body(text.slice(0, 40), text.slice(40, 200), text.slice(200))),
  );
  const heard = await hear(adapter);
  expect(heard.every((samples) => samples.length % 2 === 0)).toBe(true);
  expect([...Buffer.concat(heard)]).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  const [url, init] = fetchImpl.mock.calls[0] ?? [];
  expect(String(url)).toContain('/models/gemini-3.8-flash-tts:streamGenerateContent?alt=sse');
  expect(String(url)).not.toContain('test-key');
  expect(JSON.parse(String(init?.body)).contents[0].parts).toEqual([
    { text: 'Hello there.', speechMetadata: { style: 'Warm and calm' } },
  ]);
});

it('puts the style in front of the text for the older voices', async () => {
  const { adapter, fetchImpl } = voice(
    () => new Response(body(event(Buffer.from([1, 2])))),
    'gemini-2.5-flash-preview-tts',
  );
  await hear(adapter);
  expect(JSON.parse(String(fetchImpl.mock.calls[0]?.[1]?.body)).contents[0].parts).toEqual([
    { text: 'Warm and calm: Hello there.' },
  ]);
});

it('fails with a kind and nothing the provider wrote', async () => {
  const said = (status: number) => voice(() => new Response('PROVIDER-TEXT', { status })).adapter;
  expect(await kind(hear(said(401)))).toBe('TtsError:auth');
  expect(await kind(hear(said(429)))).toBe('TtsError:rate_limit');
  expect(await kind(hear(said(503)))).toBe('TtsError:unavailable');
  await expect(hear(said(400))).rejects.not.toThrow(/PROVIDER-TEXT|test-key/);
  // Audio in another format would be noise in the call.
  expect(await kind(hear(voice(() => new Response(body(event(Buffer.from([1, 2]), 'audio/mp3')))).adapter))).toBe(
    'TtsError:invalid_output',
  );
  const { adapter, fetchImpl } = voice(() => new Response(body()), undefined, null);
  expect(await kind(hear(adapter))).toBe('TtsError:auth');
  expect(await kind(hear(voice(() => new Response()).adapter, ' '))).toBe('TtsError:empty_text');
  expect(await kind(hear(voice(() => new Response()).adapter, 'a'.repeat(101)))).toBe('TtsError:too_long');
  expect(await kind(hear(voice(() => new Response()).adapter, 'Hi', AbortSignal.abort()))).toBe('TtsError:cancelled');
  expect(fetchImpl).not.toHaveBeenCalled();
});
