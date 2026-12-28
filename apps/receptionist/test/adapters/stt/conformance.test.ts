// PANT-2932: one suite for every `stt` adapter. Two fakes of different shapes (mu-law only with a small
// buffer; mu-law and PCM with a large one), and `stt.deepgram` and `stt.google` (PANT-3672) against a fake
// Deepgram and a fake Google on loopback.
import type { AddressInfo } from 'node:net';
import { type ListenRequest, Secret, type SttAdapter, type SttError } from '@cardea/conversation';
import { sttConformance } from '@cardea/conversation/testing';
import * as vitest from 'vitest';
import { afterAll, expect, it } from 'vitest';
import { WebSocketServer } from 'ws';
import { deepgramListener } from '../../../src/adapters/stt/deepgram.js';
import { createDeepgramListener, STT_DEEPGRAM_ID } from '../../../src/adapters/stt/deepgram-listener.js';
import { createGoogleListener, googleListener } from '../../../src/adapters/stt/google-listener.js';
import { type FakeGoogleEars, fakeGoogleEars } from '../../support/fake-google-ears.js';
import { fakeEars, type HeardLine } from '../../support/fake-stt.js';

const KEY = 'dg-test-key-1234567890';

/** A fake Deepgram: answers the first audio of every stream with an interim result and a final one. */
interface FakeDeepgram {
  url: string;
  requests: { url: string; authorization: string | undefined }[];
  received: number[];
  close(): Promise<void>;
}

async function fakeDeepgram(opts: { status?: number } = {}): Promise<FakeDeepgram> {
  const requests: FakeDeepgram['requests'] = [];
  const received: number[] = [];
  const server = new WebSocketServer({
    port: 0,
    host: '127.0.0.1',
    verifyClient: (info, done) => {
      requests.push({ url: info.req.url ?? '', authorization: info.req.headers.authorization });
      if (opts.status) done(false, opts.status);
      else done(true);
    },
  });
  await new Promise((resolve) => server.once('listening', resolve));
  server.on('connection', (socket) => {
    let answered = false;
    socket.on('message', (data: Buffer) => {
      received.push(data.length);
      if (answered) return;
      answered = true;
      const result = (transcript: string, isFinal: boolean, speechFinal: boolean) =>
        JSON.stringify({
          type: 'Results',
          is_final: isFinal,
          speech_final: speechFinal,
          channel: { alternatives: [{ transcript }] },
        });
      socket.send(result('I would', false, false));
      socket.send(result('I would like a meeting', true, true));
    });
  });
  const { port } = server.address() as AddressInfo;
  return {
    url: `ws://127.0.0.1:${port}/v1/listen`,
    requests,
    received,
    close: () =>
      new Promise((resolve) => {
        for (const client of server.clients) client.terminate();
        server.close(() => resolve());
      }),
  };
}

const heard: HeardLine[] = [];
sttConformance(
  {
    id: 'stt.ears',
    create: async () => fakeEars('stt.ears', heard, { encodings: ['mulaw'], maxBufferedBytes: 16_000 }),
  },
  vitest,
);
sttConformance(
  {
    id: 'stt.parrot',
    create: async () => fakeEars('stt.parrot', heard, { encodings: ['mulaw', 'pcm16'], maxBufferedBytes: 128_000 }),
  },
  vitest,
);

let conformanceServer: FakeDeepgram | undefined;
sttConformance(
  {
    id: STT_DEEPGRAM_ID,
    create: async () => {
      conformanceServer ??= await fakeDeepgram();
      return createDeepgramListener({ apiKey: Secret.of(KEY), url: conformanceServer.url });
    },
    dispose: async () => conformanceServer?.close(),
  },
  vitest,
);

let google: FakeGoogleEars | undefined;
sttConformance(
  {
    id: 'stt.google',
    create: async () => {
      google ??= await fakeGoogleEars();
      return createGoogleListener({ apiKey: Secret.of(KEY), url: google.url });
    },
    dispose: async () => google?.close(),
  },
  vitest,
);

const servers: { close(): Promise<void> }[] = [];
afterAll(async () => {
  for (const server of servers) await server.close();
});

/** Opens one stream and waits for its first final phrase or error. */
async function listenOnce(stt: SttAdapter, overrides: Partial<ListenRequest> = {}) {
  const phrases: { text: string; final: boolean }[] = [];
  const errors: SttError[] = [];
  let wake = () => {};
  const done = new Promise<void>((resolve) => {
    wake = resolve;
  });
  const stream = stt.listen({
    encoding: 'mulaw',
    sampleRate: 8000,
    signal: new AbortController().signal,
    onPhrase: (phrase) => {
      phrases.push(phrase);
      if (phrase.final) wake();
    },
    onError: (error) => {
      errors.push(error);
      wake();
    },
    ...overrides,
  });
  stream.audio(new Uint8Array(160).fill(0xff));
  await done;
  stream.close();
  return { phrases, errors };
}

it('stt.deepgram asks Deepgram as the Plivo line did: nova-3, 8 kHz mu-law, interim results, 400 ms endpointing, 1 s utterance end', async () => {
  const server = await fakeDeepgram();
  servers.push(server);
  const { phrases, errors } = await listenOnce(createDeepgramListener({ apiKey: Secret.of(KEY), url: server.url }));
  expect(errors).toEqual([]);
  expect(phrases).toEqual([
    { text: 'I would', final: false },
    { text: 'I would like a meeting', final: true },
  ]);
  const [request] = server.requests;
  const query = new URL(request?.url ?? '', 'ws://x').searchParams;
  expect(Object.fromEntries(query)).toEqual({
    model: 'nova-3',
    encoding: 'mulaw',
    sample_rate: '8000',
    channels: '1',
    interim_results: 'true',
    endpointing: '400',
    utterance_end_ms: '1000',
  });
  expect(request?.authorization).toBe(`Token ${KEY}`);
  expect(server.received).toEqual([160]);
});

it('stt.deepgram takes PCM as linear16 and the endpointing a request asks for', async () => {
  const server = await fakeDeepgram();
  servers.push(server);
  await listenOnce(createDeepgramListener({ apiKey: Secret.of(KEY), url: server.url }), {
    encoding: 'pcm16',
    sampleRate: 16000,
    endpointingMs: 250,
  });
  const query = new URL(server.requests[0]?.url ?? '', 'ws://x').searchParams;
  expect(query.get('encoding')).toBe('linear16');
  expect(query.get('sample_rate')).toBe('16000');
  expect(query.get('endpointing')).toBe('250');
});

it('stt.deepgram names a refused key, a rate limit and an outage, and quotes nothing', async () => {
  for (const [status, kind] of [
    [401, 'auth'],
    [429, 'rate_limit'],
    [503, 'unavailable'],
  ] as const) {
    const server = await fakeDeepgram({ status });
    servers.push(server);
    const { errors } = await listenOnce(createDeepgramListener({ apiKey: Secret.of(KEY), url: server.url }));
    expect(errors.map((error) => error.kind)).toEqual([kind]);
    expect(errors[0]?.message).toBe(`stt.deepgram: ${kind}`);
  }
  // No key: refused before anything is sent.
  expect(() =>
    createDeepgramListener({ apiKey: undefined }).listen({
      encoding: 'mulaw',
      sampleRate: 8000,
      signal: new AbortController().signal,
      onPhrase: () => {},
      onError: () => {},
    }),
  ).toThrow(expect.objectContaining({ name: 'SttError', kind: 'auth' }));
});

it('stt.deepgram declares its own key, asked in its own wizard step, and finds it missing in the doctor', async () => {
  expect(deepgramListener.secrets.map((secret) => secret.name)).toEqual(['DEEPGRAM_API_KEY']);
  expect(deepgramListener.wizardSteps.flatMap((step) => step.fields.map((field) => field.name))).toEqual([
    'DEEPGRAM_API_KEY',
  ]);
  const findings = await deepgramListener.doctor({ scopeId: 'studio', hasSecret: async () => false } as never);
  expect(findings.map((finding) => finding.level)).toEqual(['fail']);
});

/** 20 ms of a phone line in mu-law: a voice, or nobody. */
const LOUD = new Uint8Array(160).fill(0x90);
const HUSH = new Uint8Array(160).fill(0xff);

it('stt.google sends the line as 8 kHz PCM and tells a guess, the quiet and the phrase, in that order', async () => {
  const server = await fakeGoogleEars();
  servers.push(server);
  const phrases: object[] = [];
  const stream = createGoogleListener({ apiKey: Secret.of(KEY), url: server.url }).listen({
    encoding: 'mulaw',
    sampleRate: 8000,
    signal: new AbortController().signal,
    onPhrase: (phrase) => phrases.push(phrase),
    onError: (error) => phrases.push(error),
  });
  stream.audio(LOUD);
  await vitest.vi.waitFor(() => expect(phrases).toHaveLength(4));
  stream.close();
  const text = 'I would like a meeting';
  // The guess lets a caller cut the reply; the quiet words let the model start before the phrase is over.
  expect(phrases).toEqual([
    { text: 'I', final: false },
    { text, final: false },
    { text, final: false, quiet: true },
    { text, final: true },
  ]);
  expect(server.keys).toEqual([KEY]);
  expect(server.audio.map((one) => [one.mimeType, one.bytes.length])).toEqual([['audio/pcm;rate=8000', 320]]);
});

it('stt.google names a refused key, a used-up quota and an outage, and quotes nothing', async () => {
  for (const [how, kind] of [
    [{ status: 403 }, 'auth'],
    [{ status: 429 }, 'rate_limit'],
    [{ status: 503 }, 'unavailable'],
    [{ closes: [1007, 'API key not valid. Please pass a valid API key.'] }, 'auth'],
    [{ closes: [1011, 'You exceeded your current quota'] }, 'rate_limit'],
    [{ closes: [1011, 'Internal error'] }, 'unavailable'],
  ] as const) {
    const server = await fakeGoogleEars(how);
    servers.push(server);
    const { errors } = await listenOnce(createGoogleListener({ apiKey: Secret.of(KEY), url: server.url }));
    expect(errors.map((error) => error.message)).toEqual([`stt.google: ${kind}`]);
  }
  await expect(listenOnce(createGoogleListener({ apiKey: undefined }))).rejects.toMatchObject({ kind: 'auth' });
});

it('stt.google hears a call longer than one Google session: it moves to a new one in a pause', async () => {
  const lines = ['First.', 'Second.'];
  const server = await fakeGoogleEars({ next: () => lines.shift(), hears: (bytes) => bytes.readInt16LE(0) !== 0 });
  servers.push(server);
  const finals: string[] = [];
  const errors: SttError[] = [];
  const stream = createGoogleListener({ apiKey: Secret.of(KEY), url: server.url, renewAfterMs: 200 }).listen({
    encoding: 'mulaw',
    sampleRate: 8000,
    signal: new AbortController().signal,
    onPhrase: (phrase) => phrase.final && finals.push(phrase.text),
    onError: (error) => errors.push(error),
  });
  const say = async (count: number) => {
    stream.audio(LOUD);
    await vitest.vi.waitFor(() => expect(finals).toHaveLength(count), { timeout: 5000 });
  };
  await say(1);
  for (let i = 0; i < 49; i++) stream.audio(HUSH);
  expect(server.keys).toHaveLength(1);
  stream.audio(HUSH);
  await say(2);
  stream.close();
  expect(finals).toEqual(['First.', 'Second.']);
  expect(server.keys).toHaveLength(2);
  expect(errors).toEqual([]);
});

it('stt.google copies the model key on a yes, asks one on a no, and finds it missing in the doctor', async () => {
  const asked = (reuse: boolean) =>
    googleListener.wizardSteps
      .filter((step) => step.when?.({ reuse_model_account: reuse }) ?? true)
      .flatMap((step) => step.fields.map((field) => field.name));
  expect(asked(true)).toEqual(['reuse_model_account']);
  expect(asked(false)).toEqual(['reuse_model_account', 'API_KEY']);
  const findings = await googleListener.doctor({ scopeId: 'studio', hasSecret: async () => false } as never);
  expect(findings.map((finding) => finding.level)).toEqual(['fail']);
});
