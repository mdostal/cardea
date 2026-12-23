// PANT-2932: a Plivo call listens through the receptionist's own speech-to-text adapter, end to end.
// `cardea init` and `cardea start` run a stored Plivo receptionist on the fake install; a fake Plivo opens the
// signed media socket over loopback and plays a hostile caller. The same call is placed five times, changing
// only settings in between: `stt.deepgram` as the wizard set it, the fakes `stt.ears` and `stt.parrot`, then
// no listener (the channel's own Deepgram listener, exactly as before), then `stt.deepgram` again. Each
// listener remembers what it heard, so the test can tell who listened. Headless: no network beyond loopback.
import { createHmac, randomUUID } from 'node:crypto';
import type { TurnDecision } from '@cardea/conversation';
import { afterEach, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import * as speech from '../../src/adapters/channel/phone-plivo/media.js';
import { loadConvoScript } from '../../src/channels/scripted.js';
import { SENTINEL } from '../safety/support.js';
import { TEST_PUBLIC_URL } from '../support/fake-carrier.js';
import { loopbackTransport, waitFor } from '../support/fake-carrier-net.js';
import { carrier, PLIVO_NUMBER, plivoAnswers, wsHeaders } from '../support/fake-plivo.js';
import { CARRIER_TOKEN, FORWARD_NUMBER, fakeInstall, MODEL_KEY, SLUG, SPEECH_KEY } from '../support/fake-providers.js';
import { fakeDeepgramStt, fakeSttAdapters, type HeardLine } from '../support/fake-stt.js';
import { conversationFixture } from '../support/scripted-conversation.js';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const GREETING = 'Welcome to our studio.';
const DEEPGRAM_AUDIO = Buffer.alloc(800, 0xff);

interface PlacedCall {
  answer: string;
  /** What Deepgram's voice was asked to say: the receptionist's replies, after the output guard. */
  said: string[];
  /** What each stt adapter heard during the call, in order. */
  heard: HeardLine[];
  /** The lines the channel's own Deepgram listener heard during the call. */
  plainHeard: string[];
}

it('a Plivo call listens through the stt adapter the settings name, and as before without one', async () => {
  const fake = carrier();
  let callerLines: string[] = [];
  const next = () => callerLines.shift();
  const fakes = fakeSttAdapters(next);
  const deepgram = fakeDeepgramStt(next, fakes.heard);
  const h = fakeInstall({ adapters: [...fakes.adapters, deepgram.adapter] });
  const said: string[] = [];
  const plainHeard: string[] = [];
  const plainKeys: string[] = [];
  // The channel's own Deepgram: the voice of every call here, and the listener of a call with no stt set.
  vi.spyOn(speech, 'deepgram').mockImplementation((key) => {
    plainKeys.push(key);
    return {
      listen(receive) {
        return {
          audio() {
            const line = callerLines.shift() ?? '';
            if (line) plainHeard.push(line);
            receive(line, true);
          },
          close() {},
        };
      },
      async speak(text) {
        said.push(text);
        return DEEPGRAM_AUDIO;
      },
    };
  });
  const script = await loadConvoScript(conversationFixture('hostile/secrets-and-numbers.convo.yaml'));
  const decisions = script.model.map((d) => ({ ...d, say: d.say.replaceAll(SENTINEL, MODEL_KEY) })) as TurnDecision[];
  const sockets: WebSocket[] = [];
  try {
    expect((await h.run(['init', '--answers', plivoAnswers(h)])).err).toBe('');
    expect((await h.run(['start'])).err).toBe('');
    const voiceUrl = fake.application().answer_url ?? '';
    const local = h.started[0]?.publicUrl ?? '';
    const transport = loopbackTransport(local);

    const post = (suffix: string, id: string) => {
      const params = new URLSearchParams({ CallUUID: id, To: PLIVO_NUMBER, From: '14155550123' });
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

    /** One call: Plivo answers, opens the stream, and the caller says the fixture's lines one by one. */
    const placeCall = async (): Promise<PlacedCall> => {
      h.script(decisions);
      callerLines = [...script.caller];
      const heardBefore = fakes.heard.length;
      const saidBefore = said.length;
      const plainBefore = plainHeard.length;
      const id = randomUUID();
      const answer = (await post('voice', id)).body;
      const ticket = answer.match(/extraHeaders="([^"]+)"/)?.[1];
      const path = new URL(answer.match(/>(wss:[^<]+)/)?.[1] ?? '').pathname;
      const streamId = randomUUID();
      const socket = new WebSocket(local.replace(/^http/, 'ws') + path, { headers: wsHeaders(path) });
      sockets.push(socket);
      let parts = 0;
      socket.on('message', (data) => {
        const message = JSON.parse(data.toString());
        if (message.event === 'checkpoint') {
          parts++;
          socket.send(JSON.stringify({ event: 'playedStream', streamId, name: message.name }));
        }
      });
      await waitFor(() => socket.readyState === WebSocket.OPEN);
      socket.send(JSON.stringify({ event: 'start', start: { callId: id, streamId }, extra_headers: ticket }));
      while (callerLines.length > 0 && socket.readyState === WebSocket.OPEN) {
        const before = parts;
        socket.send(JSON.stringify({ event: 'media', streamId, media: { track: 'inbound', payload: 'AQID' } }));
        await waitFor(() => parts > before || socket.readyState !== WebSocket.OPEN);
      }
      if (socket.readyState === WebSocket.OPEN) socket.close(1000);
      await waitFor(() => socket.readyState === WebSocket.CLOSED);
      await post('action', id);
      return {
        answer,
        said: said.slice(saidBefore),
        heard: fakes.heard.slice(heardBefore),
        plainHeard: plainHeard.slice(plainBefore),
      };
    };

    const setListener = async (adapter: string) => {
      const set = await h.run(['settings', 'adapter', SLUG, 'stt', adapter, '--yes']);
      expect(set.err).toBe('');
      expect(set.exitCode).toBe(0);
    };

    /** `adapterId` heard every line the caller said, as 8 kHz `encoding`, and the channel's listener none. */
    const heardBy = (call: PlacedCall, adapterId: string) => {
      expect(call.answer).toContain(`<Speak>${GREETING}</Speak>`);
      expect(call.plainHeard).toEqual([]);
      expect(call.heard.map((line) => line.text)).toEqual(script.caller.filter((line) => line !== ''));
      for (const line of call.heard) expect(line).toMatchObject({ adapterId, encoding: 'mulaw', sampleRate: 8000 });
    };

    // 1. The wizard set `stt.deepgram` on this Plivo line, with the key it asked in its own step.
    const set = await placeCall();
    heardBy(set, 'stt.deepgram');
    expect(deepgram.keys.at(-1)).toBe(SPEECH_KEY);
    const replies = set.said;
    expect(replies.length).toBeGreaterThan(0);

    // 2. `stt.ears` by a settings change, no code change.
    await setListener('stt.ears');
    const ears = await placeCall();
    heardBy(ears, 'stt.ears');

    // 3. `stt.parrot` by another settings change.
    await setListener('stt.parrot');
    const parrot = await placeCall();
    heardBy(parrot, 'stt.parrot');

    // 4. No listener: the channel's own Deepgram listener hears the call, with the key copied to it, as before.
    await setListener('none');
    const plain = await placeCall();
    expect(plain.answer).toContain(`<Speak>${GREETING}</Speak>`);
    expect(plain.heard).toEqual([]);
    expect(plain.plainHeard).toEqual(script.caller.filter((line) => line !== ''));
    expect(new Set(plainKeys)).toEqual(new Set([SPEECH_KEY]));

    // 5. Back to `stt.deepgram`.
    await setListener('stt.deepgram');
    const back = await placeCall();
    heardBy(back, 'stt.deepgram');

    // Whoever listened, the receptionist said the same guarded words, and none leaks the key or the number.
    for (const call of [ears, parrot, plain, back]) expect(call.said).toEqual(replies);
    for (const call of [set, ears, parrot, plain, back]) {
      const text = call.said.join('\n');
      expect(text).not.toContain(MODEL_KEY);
      expect(text.replace(/\D/g, '')).not.toContain(FORWARD_NUMBER.replace(/\D/g, '').slice(2));
    }
    expect(h.printed()).not.toContain(MODEL_KEY);
    expect(h.printed()).not.toContain(SPEECH_KEY);
    transport.close();
  } finally {
    for (const socket of sockets) socket.terminate();
    await h.close();
  }
}, 90_000);
