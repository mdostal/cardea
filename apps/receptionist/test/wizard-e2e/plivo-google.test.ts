// PANT-3672: a Plivo call heard and answered with one Google key. The receptionist runs on a Google model; its
// signed-in person connects Plivo in the browser with the Plivo keys only, buys a number and gets a call. Then the
// state an older version left behind (Plivo connected, nothing that hears) is finished with one press and no key.
// Google's transcription is a fake on loopback behind the real `stt.google`; nothing reaches the network.
import { createHmac, randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { TtsAdapter, TurnDecision } from '@cardea/conversation';
import { afterEach, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import { googleLlm } from '../../src/adapters/llm/google.js';
import { createGoogleListener, googleListener } from '../../src/adapters/stt/google-listener.js';
import { googleSpeech } from '../../src/adapters/tts/google.js';
import { scriptedLlm } from '../../src/channels/scripted.js';
import { PHONE_ROUTE } from '../../src/control/ui/phone-route.js';
import { TEST_PUBLIC_URL } from '../support/fake-carrier.js';
import { loopbackTransport, waitFor } from '../support/fake-carrier-net.js';
import { type FakeGoogleEars, fakeGoogleEars } from '../support/fake-google-ears.js';
import { carrier, PLIVO_NUMBER, wsHeaders } from '../support/fake-plivo.js';
import {
  CARRIER_SID,
  CARRIER_TOKEN,
  type FakeInstall,
  fakeInstall,
  MODEL_KEY,
  NO_PHONE,
  SLUG,
} from '../support/fake-providers.js';
import { SECRETS_FILE } from '../support/secrets-file.js';

let install: FakeInstall | undefined;
let google: FakeGoogleEars | undefined;
afterEach(async () => {
  await install?.close();
  await google?.close();
  install = undefined;
  google = undefined;
  vi.unstubAllGlobals();
});

const LINE = 'I would like to book a consultation.';
const REPLY = 'Happy to help with that.';
const PLIVO_KEYS = { AUTH_ID: CARRIER_SID, AUTH_TOKEN: CARRIER_TOKEN };

/** A WAV of 100 ms: what Google's voice gives back. */
function wav(): Uint8Array {
  const head = Buffer.alloc(44);
  head.write('RIFF', 0);
  head.writeUInt32LE(36 + 4800, 4);
  head.write('WAVEfmt ', 8);
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20);
  head.writeUInt16LE(1, 22);
  head.writeUInt32LE(24000, 24);
  head.writeUInt32LE(48000, 28);
  head.writeUInt16LE(2, 32);
  head.writeUInt16LE(16, 34);
  head.write('data', 36);
  head.writeUInt32LE(4800, 40);
  return new Uint8Array(Buffer.concat([head, Buffer.alloc(4800)]));
}

it('a Plivo line is connected, heard and answered with only a Google key', async () => {
  const fake = carrier();
  const lines: string[] = [];
  const ears = await fakeGoogleEars({ next: () => lines.shift() });
  google = ears;
  const said: string[] = [];
  const voiceKeys: (string | undefined)[] = [];
  // The same reply however often it is asked: it may be asked once more while the caller goes quiet.
  const model = scriptedLlm(Array.from({ length: 20 }, () => ({ say: REPLY, action: null }) as TurnDecision));
  const h = fakeInstall({
    keyCheckFetch: async () => Response.json({}),
    adapters: [
      { ...googleLlm, create: async () => model },
      {
        ...googleListener,
        create: async (scope) => createGoogleListener({ apiKey: await scope.secrets.get('API_KEY'), url: ears.url }),
      },
      {
        ...googleSpeech,
        async create(scope) {
          voiceKeys.push((await scope.secrets.get('API_KEY'))?.reveal());
          return {
            id: googleSpeech.id,
            formats: ['wav'],
            maxChars: 2000,
            async speak({ text }) {
              said.push(text);
              return { audio: wav(), format: 'wav' };
            },
          } as TtsAdapter;
        },
      },
    ],
  });
  install = h;
  const must = async (...argv: string[]) => {
    const run = await h.run(argv, { isTerminal: true, confirm: true });
    expect(run.exitCode, run.err).toBe(0);
    return run.out;
  };
  const answers = h.answersFile({
    ...NO_PHONE,
    'reach.browser_voice': false,
    'voice_runtime.livekit.stt_provider': undefined,
    'voice_runtime.livekit.tts_voice': undefined,
    'voice_runtime.livekit.OPENAI_API_KEY_FILE': undefined,
    'voice_runtime.livekit.fetch_server': undefined,
    'adapters.llm': 'llm.google',
    'llm.openai.model': undefined,
    'llm.openai.API_KEY_FILE': undefined,
    'llm.google.model': 'gemini-3.5-flash',
    'llm.google.API_KEY_FILE': join(h.scratch, 'model.key'),
  });
  await must('init', '--answers', answers);

  /** Starts Cardea and signs a browser in; the page's requests, as the page sends them. */
  const start = async () => {
    await h.started.splice(0).at(-1)?.close();
    await must('start');
    const url = h.started.at(-1)?.operatorUrl as string;
    const headers = { origin: url, 'content-type': 'application/json' };
    const code = /\b([A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4})\b/.exec(await must('ui', 'pair'))?.[1];
    const signed = await fetch(`${url}/api/v1/ui/session`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ code, device: 'Test browser' }),
    });
    const { token } = (await signed.json()) as { token: string };
    return async (ask: object) => {
      const answer = await fetch(`${url}${PHONE_ROUTE}`, {
        method: 'POST',
        headers: { ...headers, authorization: `Bearer ${token}` },
        body: JSON.stringify({ receptionist: SLUG, ...ask }),
      });
      const text = await answer.text();
      expect(answer.status, text).toBe(200);
      expect(text).not.toContain(MODEL_KEY);
      // biome-ignore lint/suspicious/noExplicitAny: the test reads the answer as the page does
      return JSON.parse(text) as any;
    };
  };

  /** One signed call: the caller says `LINE` once the greeting has played. `lost`: nobody can hear them. */
  const call = async (lost = false) => {
    const heardFrom = said.length;
    const audioFrom = ears.audio.length;
    const local = h.started.at(-1)?.publicUrl ?? '';
    const transport = loopbackTransport(local);
    const path = new URL(fake.application().answer_url ?? '').pathname;
    const id = randomUUID();
    const params = new URLSearchParams({ CallUUID: id, From: '14155550123', To: PLIVO_NUMBER });
    const signature = createHmac('sha256', CARRIER_TOKEN)
      .update(`${TEST_PUBLIC_URL + path}?${[...params].flat().join('')}.nonce`)
      .digest('base64');
    const answer = await transport.post({
      path,
      pathSuffix: 'voice',
      query: '',
      body: params.toString(),
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        'x-plivo-signature-v3': signature,
        'x-plivo-signature-v3-nonce': 'nonce',
      },
    });
    const ticket = answer.body.match(/extraHeaders="([^"]+)"/)?.[1];
    const media = new URL(answer.body.match(/>(wss:[^<]+)/)?.[1] ?? '').pathname;
    const streamId = randomUUID();
    const socket = new WebSocket(local.replace(/^http/, 'ws') + media, { headers: wsHeaders(media) });
    try {
      let played = 0;
      socket.on('message', (data) => {
        const message = JSON.parse(data.toString());
        if (message.event !== 'checkpoint') return;
        played++;
        socket.send(JSON.stringify({ event: 'playedStream', streamId, name: message.name }));
      });
      await waitFor(() => socket.readyState === WebSocket.OPEN);
      socket.send(JSON.stringify({ event: 'start', start: { callId: id, streamId }, extra_headers: ticket }));
      await waitFor(() => played > 0);
      const greeted = said.length;
      lines.push(LINE);
      const payload = Buffer.alloc(160, 0x90).toString('base64');
      socket.send(JSON.stringify({ event: 'media', streamId, media: { track: 'inbound', payload } }));
      if (lost) {
        await waitFor(() => socket.readyState === WebSocket.CLOSED, 20_000);
        expect(said).toHaveLength(greeted);
        return;
      }
      await waitFor(() => said.length > greeted, 8000);
      expect(said.slice(greeted).join(' ')).toContain(REPLY);
      expect(said.length).toBeGreaterThan(heardFrom);
      expect(ears.audio.slice(audioFrom).map((one) => one.mimeType)).toEqual(['audio/pcm;rate=8000']);
    } finally {
      socket.terminate();
      transport.close();
    }
  };

  let post = await start();
  const first = (await post({})).companies.find((one: { id: string }) => one.id === 'plivo');
  expect(first.keys.map((key: { name: string }) => key.name)).toEqual(['AUTH_ID', 'AUTH_TOKEN']);
  expect(first.about).toContain('Google hears the calls and speaks the answers');
  expect(first.about).not.toContain('Deepgram');
  expect(await post({ company: 'plivo', keys: PLIVO_KEYS })).toMatchObject({ connected: true, unfinished: false });
  const number = `+${PLIVO_NUMBER}`;
  await post({ look: { country: 'US' } });
  expect(await post({ buy: number })).toMatchObject({ number });
  post = await start();
  expect(await post({})).toMatchObject({ number, ready: true });
  await call();

  // Plivo and its keys, with nothing that hears or speaks: finished with one press, and the number stays.
  // The Google key is the install's, as browser setup saves it, and not this receptionist's own.
  for (const capability of ['stt', 'tts', 'voice_runtime']) {
    await must('settings', 'adapter', SLUG, capability, 'none', '--yes');
  }
  const file = join(h.home, SECRETS_FILE);
  const names = readFileSync(file, 'utf8').split('\n');
  const own = names.filter((line) => /^CARDEA_SECRET__[^_].*_PGOOGLE__API_KEY=/.test(line));
  expect(own.length).toBeGreaterThan(0);
  const shared = `CARDEA_SECRET___X__LLM_PGOOGLE__API_KEY=${MODEL_KEY}`;
  writeFileSync(file, [...names.filter((line) => !own.includes(line)), shared, ''].join('\n'), { mode: 0o600 });
  const left = await post({});
  expect(left).toMatchObject({ company: 'Plivo', connected: false, unfinished: true, ready: false, number });
  expect(left.companies.find((one: { id: string }) => one.id === 'plivo').keys).toEqual([]);
  expect(await post({ company: 'plivo', keys: {} })).toMatchObject({ connected: true, unfinished: false, number });
  post = await start();
  expect(await post({})).toMatchObject({ number, ready: true });
  await call();

  // Google never gets ready, as on a real call: the listening starts again and hears what was said meanwhile (PANT-4160).
  ears.trouble.push('silent');
  await call();
  // It breaks each time: the call ends, as our failure and as one to ring back, not as a caller who hung up.
  ears.trouble.push(...Array.from({ length: 6 }, () => 'closes' as const));
  await call(true);
  const last = JSON.parse(await must('calls', 'list', SLUG, '--json'));
  expect((last.calls ?? last)[0]).toMatchObject({
    outcome: { kind: 'ended', why: 'our_failure' },
    missed: 'our_failure',
  });

  expect(new Set(ears.keys)).toEqual(new Set([MODEL_KEY]));
  expect(new Set(voiceKeys)).toEqual(new Set([MODEL_KEY]));
  for (const secret of [MODEL_KEY, CARRIER_TOKEN]) expect(h.printed()).not.toContain(secret);
  expect(h.logged()).not.toContain(LINE);
  expect(h.outbound).toEqual([]);
}, 120_000);
