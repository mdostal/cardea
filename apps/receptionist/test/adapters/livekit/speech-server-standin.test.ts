// PANT-3460: the voice worker's speech to text and text to speech go to a speech server of your own that
// speaks the OpenAI audio API, and to no other host. A stand-in server on loopback answers both requests.
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { initializeLogger, loggerOptions } from '@livekit/agents';
import { AudioFrame } from '@livekit/rtc-node';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { sessionSpeech, type WorkerEnv } from '../../../src/adapters/voice-runtime/livekit/worker.js';

interface Seen {
  method: string;
  path: string;
  authorization: string | undefined;
  body: string;
}

const seen: Seen[] = [];
let server: Server;
let baseUrl: string;

const read = async (request: IncomingMessage): Promise<string> => {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString('latin1');
};

beforeAll(async () => {
  if (!loggerOptions()) initializeLogger({ pretty: false, level: 'silent' });
  server = createServer(async (request, response) => {
    const body = await read(request);
    seen.push({
      method: request.method ?? '',
      path: request.url ?? '',
      authorization: request.headers.authorization,
      body,
    });
    if (request.url === '/v1/audio/transcriptions') {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ text: 'I would like to book a call' }));
      return;
    }
    if (request.url === '/v1/audio/speech') {
      // 0.1 s of 24 kHz mono 16-bit silence: what `response_format: pcm` returns.
      response.writeHead(200, { 'content-type': 'audio/pcm' });
      response.end(Buffer.alloc(4800));
      return;
    }
    response.writeHead(404);
    response.end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
});

afterAll(async () => {
  vi.unstubAllGlobals();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

const env = (key: string): WorkerEnv => ({
  linkPort: 1,
  linkKey: 'link',
  sttModel: 'Systran/faster-whisper-small',
  ttsModel: 'speaches-ai/Kokoro-82M-v1.0-ONNX',
  ttsVoice: 'af_heart',
  endpointingDelayMs: 500,
  speechServer: { baseUrl, key },
});

it('a talk is written down and answered through your own speech server, and no other host is asked', async () => {
  const realFetch = globalThis.fetch;
  const hosts: URL[] = [];
  vi.stubGlobal('fetch', (input: string | URL | Request, init?: RequestInit) => {
    hosts.push(new URL(input instanceof Request ? input.url : String(input)));
    return realFetch(input, init);
  });
  const { stt, tts } = sessionSpeech(env('own-server-key'));

  // What the caller says is written down by the server.
  const frame = new AudioFrame(new Int16Array(1600), 16_000, 1, 1600);
  const heard = await stt.recognize([frame]);
  expect(heard.alternatives?.[0]?.text).toBe('I would like to book a call');

  // The reply is spoken by the server.
  const frames: AudioFrame[] = [];
  for await (const chunk of tts.synthesize('Of course. Which day suits you?')) frames.push(chunk.frame);
  expect(frames.length).toBeGreaterThan(0);

  expect(seen.map((one) => `${one.method} ${one.path}`)).toEqual([
    'POST /v1/audio/transcriptions',
    'POST /v1/audio/speech',
  ]);
  // Its own key goes to it; nothing went to OpenAI or any host but the loopback server.
  for (const one of seen) expect(one.authorization).toBe('Bearer own-server-key');
  expect(seen[0]?.body).toContain('Systran/faster-whisper-small');
  expect(JSON.parse(seen[1]?.body ?? '{}')).toMatchObject({
    model: 'speaches-ai/Kokoro-82M-v1.0-ONNX',
    voice: 'af_heart',
    input: 'Of course. Which day suits you?',
  });
  const own = new URL(baseUrl).host;
  // A `data:` URL is the client reading the recorded audio in memory; every request that leaves the
  // process goes to the loopback server.
  const network = hosts.filter((url) => url.protocol !== 'data:');
  expect(network.length).toBe(2);
  expect(network.filter((url) => url.host !== own).map(String)).toEqual([]);
  await tts.close();
});

it('a server that asks for no key gets a placeholder, never an OpenAI key', async () => {
  seen.length = 0;
  const { tts } = sessionSpeech(env(''));
  for await (const _chunk of tts.synthesize('Hello')) {
    // drain
  }
  expect(seen[0]?.authorization).toBe('Bearer no-key');
  await tts.close();
});
