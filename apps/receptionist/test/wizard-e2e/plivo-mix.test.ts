// PANT-3386: a mixed role on a Plivo line greets and speaks as the assistant each call is recorded with. Two
// assistants with different voices share the role; the pick is made as the carrier answers, so the first line
// names the picked one and every line of the call is spoken in its voice. A fake Plivo places the calls over
// loopback and a fake speech adapter remembers the voice it was asked for. Invented names and numbers only.
import { createHmac, randomUUID } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import * as speech from '../../src/adapters/channel/phone-plivo/media.js';
import { ReceptionistStores } from '../../src/store/receptionist-store.js';
import { openSystemStore } from '../../src/store/system-store.js';
import { slug } from '../store/fixtures.js';
import { TEST_PUBLIC_URL } from '../support/fake-carrier.js';
import { loopbackTransport, waitFor } from '../support/fake-carrier-net.js';
import { carrier, PLIVO_NUMBER, plivoAnswers, wsHeaders } from '../support/fake-plivo.js';
import { CARRIER_TOKEN, fakeInstall, SLUG } from '../support/fake-providers.js';
import { fakeDeepgramStt } from '../support/fake-stt.js';
import { fakeSpeechAdapters } from '../support/fake-tts.js';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const VOICES: Record<string, string> = { Ada: 'alloy', Bo: 'coral' };
const SLUGS: Record<string, string> = { Ada: 'ada', Bo: 'bo' };

it('greets and speaks every call of a mixed role as the assistant the call is recorded with', async () => {
  const fake = carrier();
  const { adapters, heard } = fakeSpeechAdapters();
  let callerLines: string[] = [];
  const ears = fakeDeepgramStt(() => callerLines.shift());
  const h = fakeInstall({ adapters: [...adapters, ears.adapter] });
  vi.spyOn(speech, 'deepgram').mockImplementation(() => ({
    listen() {
      throw new Error('the line listens through its stt adapter');
    },
    async speak() {
      throw new Error('the line speaks through its tts adapter');
    },
  }));
  const sockets: WebSocket[] = [];
  const ok = async (argv: string[]) => {
    const run = await h.run(argv, { confirm: true });
    expect(run.err, argv.join(' ')).toBe('');
  };
  try {
    // The stored greeting is the default one, so it names whoever answers.
    const answers = plivoAnswers(h, { 'screening.greeting': undefined });
    expect((await h.run(['init', '--answers', answers])).err).toBe('');
    await ok(['settings', 'adapter', SLUG, 'tts', 'tts.openai', '--yes']);
    for (const name of ['Ada', 'Bo']) {
      await ok([
        ...['assistants', 'set', SLUGS[name] ?? '', '--name', name],
        ...['--voice-provider', 'openai', '--voice', VOICES[name] ?? ''],
      ]);
    }
    await ok([
      ...['roles', 'assign', SLUG, '--audience', 'outside', '--default', 'ada', '--allow', 'bo'],
      ...['--pick', 'mix', '--weight', 'ada=1', '--weight', 'bo=1'],
    ]);
    expect((await h.run(['start'])).err).toBe('');
    const voiceUrl = fake.application().answer_url ?? '';
    const local = h.started[0]?.publicUrl ?? '';
    const transport = loopbackTransport(local);

    const post = (suffix: string, id: string, from: string) => {
      const params = new URLSearchParams({ CallUUID: id, To: PLIVO_NUMBER, From: from });
      params.sort();
      const path = new URL(voiceUrl).pathname.replace(/voice$/, suffix);
      const signature = createHmac('sha256', CARRIER_TOKEN)
        .update(`${TEST_PUBLIC_URL + path}?${[...params].flat().join('')}.nonce`)
        .digest('base64');
      return transport.post({
        path,
        pathSuffix: suffix,
        query: '',
        body: params.toString(),
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          'x-plivo-signature-v3': signature,
          'x-plivo-signature-v3-nonce': 'nonce',
        },
      });
    };

    /** One call from `from`: the greeting, one caller line and the reply; what was spoken, in order. */
    const placeCall = async (from: string) => {
      h.script([{ say: 'Thank you, I will pass that on.', action: null }]);
      callerLines = ['Hello, my name is Riley Sample.'];
      const heardBefore = heard.length;
      const id = randomUUID();
      const answer = (await post('voice', id, from)).body;
      // The adapter says the greeting on the stream, so the carrier says nothing itself.
      expect(answer).not.toContain('<Speak>');
      const ticket = answer.match(/extraHeaders="([^"]+)"/)?.[1];
      const path = new URL(answer.match(/>(wss:[^<]+)/)?.[1] ?? '').pathname;
      const streamId = randomUUID();
      const socket = new WebSocket(local.replace(/^http/, 'ws') + path, { headers: wsHeaders(path) });
      sockets.push(socket);
      let parts = 0;
      socket.on('message', (data) => {
        const message = JSON.parse(data.toString());
        if (message.event === 'checkpoint') {
          parts += 1;
          socket.send(JSON.stringify({ event: 'playedStream', streamId, name: message.name }));
        }
      });
      await waitFor(() => socket.readyState === WebSocket.OPEN);
      socket.send(JSON.stringify({ event: 'start', start: { callId: id, streamId }, extra_headers: ticket }));
      await waitFor(() => parts >= 1);
      const before = parts;
      socket.send(JSON.stringify({ event: 'media', streamId, media: { track: 'inbound', payload: 'AQID' } }));
      await waitFor(() => parts > before || socket.readyState !== WebSocket.OPEN);
      if (socket.readyState === WebSocket.OPEN) socket.close(1000);
      await waitFor(() => socket.readyState === WebSocket.CLOSED);
      await post('action', id, from);
      return heard.slice(heardBefore);
    };

    const system = await openSystemStore(h.home);
    const stores = new ReceptionistStores(h.home, system);
    try {
      const store = await stores.get(slug(SLUG));
      const seen = new Set<string>();
      /** The one call recorded since the last look, once the call's end has been written. */
      const recorded = async () => {
        const deadline = Date.now() + 15_000;
        for (;;) {
          const rows = await store.all<{ id: string; assistant: string | null; assistant_from: string | null }>(
            'select id, assistant, assistant_from from calls',
          );
          const fresh = rows.filter((row) => !seen.has(row.id));
          if (fresh.length > 0 || Date.now() > deadline) {
            for (const row of fresh) seen.add(row.id);
            return fresh.map(({ assistant, assistant_from }) => ({ assistant, assistant_from }));
          }
          await new Promise((resolve) => setTimeout(resolve, 5));
        }
      };
      const greeted = new Set<string>();
      for (let i = 0; i < 12; i += 1) {
        const spoken = await placeCall(`1415555${String(1000 + i)}`);
        expect(spoken.length).toBeGreaterThan(1);
        const name = /this is (Ada|Bo) with /.exec(spoken[0]?.text ?? '')?.[1];
        expect(name, spoken[0]?.text).toBeDefined();
        if (name === undefined) continue;
        greeted.add(name);
        // Every line of the call, the greeting first, is spoken in the voice of the assistant it named.
        for (const line of spoken)
          expect({ voice: line.voice, adapterId: line.adapterId }).toEqual({
            voice: VOICES[name],
            adapterId: 'tts.openai',
          });
        // And the call is recorded with that same assistant.
        expect(await recorded()).toEqual([{ assistant: SLUGS[name], assistant_from: 'mix' }]);
      }
      // Both assistants answered some of the twelve callers.
      expect([...greeted].sort()).toEqual(['Ada', 'Bo']);

      // PANT-3657: with greetings of their own, one caller hears another one each time, and it is the line the
      // transcript of that call begins with.
      for (const one of ['ada', 'bo'])
        await ok([
          ...['assistants', 'greetings', 'set', one, '--line', 'hello=Hi, {name} here.'],
          ...['--line', 'hello=Hey, it is {name}.', '--line', 'asks_who=Who is calling?', '--line', 'extra:off=Off.'],
        ]);
      const openings: string[] = [];
      for (let i = 0; i < 3; i += 1) {
        // The adapter speaks sentence by sentence.
        const first = (await placeCall('14155550199'))
          .slice(0, 2)
          .map((line) => line.text)
          .join(' ');
        expect(first).toMatch(/^(Hi, (Ada|Bo) here\.|Hey, it is (Ada|Bo)\.) Who is calling\?$/);
        expect(first).not.toBe(openings.at(-1));
        openings.push(first);
        const known = new Set(seen);
        expect(await recorded()).toHaveLength(1);
        const id = [...seen].find((one) => !known.has(one)) ?? '';
        expect(await store.get('select text from call_turns where call_id = ? order by idx limit 1', [id])).toEqual({
          text: first,
        });
      }
    } finally {
      await stores.closeAll();
      await system.close();
    }
  } finally {
    for (const socket of sockets) socket.terminate();
    await h.close();
  }
}, 120_000);
