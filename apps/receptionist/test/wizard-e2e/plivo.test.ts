import { createHmac, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import { plivoChannel, settingsSchema } from '../../src/adapters/channel/phone-plivo/adapter.js';
import * as speech from '../../src/adapters/channel/phone-plivo/media.js';
import { escapeXml } from '../../src/adapters/channel/phone-plivo/protocol.js';
import { plivoNumbers } from '../../src/adapters/numbers/plivo/adapter.js';
import { createCarrierSpeechRuntime } from '../../src/adapters/voice-runtime/carrier-speech/runtime.js';
import { readOperatorToken } from '../../src/home/token.js';
import { RECORDING_ANNOUNCEMENT } from '../../src/recording/index.js';
import { collectAnswers } from '../../src/wizard/setup.js';
import { fixtureDecisions } from '../adapters/phone/helpers.js';
import { TEST_PUBLIC_URL } from '../support/fake-carrier.js';
import { loopbackTransport, waitFor } from '../support/fake-carrier-net.js';
import { carrier, PLIVO_NUMBER, plivoAnswers, wsHeaders } from '../support/fake-plivo.js';
import {
  CARRIER_SID,
  CARRIER_TOKEN,
  FIT_CRITERIA,
  FORWARD_NUMBER,
  fakeInstall,
  MODEL_KEY,
  SLUG,
  SPEECH_KEY,
} from '../support/fake-providers.js';
import { FakeRelayClient } from '../support/fake-relay.js';
import { fakeDeepgramStt } from '../support/fake-stt.js';
import { fakeClock } from '../support/scripted-conversation.js';
import { scriptedPrompter } from '../wizard/support.js';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const number = PLIVO_NUMBER;
it('rejects unconfirmed rent and refreshes only a changed application', async () => {
  const fake = carrier();
  const numbers = plivoNumbers('test', 'token');
  await expect(numbers.buy(`+${number}`, { e164: '+14155550104' })).rejects.toMatchObject({ kind: 'confirmation' });
  expect(fake.calls).toEqual([]);
  for (const host of ['one', 'one', 'two'])
    await numbers.bind(number, { voiceUrl: `https://${host}.example.com/hooks/abc/voice` });
  expect(fake.calls.filter((c) => c.startsWith('POST'))).toEqual([
    'POST Application/',
    `POST Number/${number}/`,
    'POST Application/123/',
  ]);
});
it('buys in setup, binds at startup, answers, streams a conversation and forwards only to the stored operator', async () => {
  const fake = carrier();
  const lines = [
    'Hello, my name is Riley Sample.',
    'I am calling from Example Publishing.',
    'We have a book design project starting next month.',
  ];
  // The receptionist hears callers through `stt.deepgram`, set up by the wizard (PANT-2932).
  const ears = fakeDeepgramStt(() => lines.shift());
  const h = fakeInstall({ adapters: [ears.adapter] });
  let ws: WebSocket | undefined;
  vi.spyOn(speech, 'deepgram').mockImplementation(() => ({
    listen() {
      throw new Error('the line listens through its stt adapter');
    },
    async speak() {
      return Buffer.from([1, 2, 3]);
    },
  }));
  try {
    const answers = plivoAnswers(h, { 'recording.audio_default': true });
    const init = await h.run(['init', '--answers', answers]);
    expect(init.err).toBe('');
    expect(init.out).toContain('phone: ready');
    expect((await h.run(['start'])).err).toBe('');
    expect(fake.calls.filter((c) => c === `POST PhoneNumber/${number}/`)).toHaveLength(1);
    expect(fake.attached(), JSON.stringify(fake.calls)).toBe(true);
    const voice = fake.application().answer_url ?? '';
    expect(voice).toMatch(/^https:\/\/cardea\.example\.com\/hooks\/[^/]+\/voice$/);
    expect(fake.application().answer_method).toBe('POST');
    const local = h.started[0]?.publicUrl ?? '';
    const transport = loopbackTransport(local);
    const id = randomUUID();
    const post = (suffix: string, valid = true, more: Record<string, string> = {}) => {
      const params = new URLSearchParams({ CallUUID: id, To: number, From: '14155550123', ...more });
      params.sort();
      const path = new URL(voice).pathname.replace(/voice$/, suffix);
      const canonical = `${TEST_PUBLIC_URL + path}?${[...params].flat().join('')}.nonce`;
      const signature = createHmac('sha256', valid ? CARRIER_TOKEN : 'wrong')
        .update(canonical)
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
    expect((await post('voice', false)).status).toBe(403);
    const answer = await post('voice');
    // Audio is recorded (PANT-3736): the carrier says so before the greeting, and nothing is recorded yet.
    expect(answer.body).toContain(`<Speak>${escapeXml(RECORDING_ANNOUNCEMENT)} Welcome to our studio.</Speak>`);
    expect(fake.recordings.log).toEqual([]);
    const ticket = answer.body.match(/extraHeaders="([^"]+)"/)?.[1];
    const path = new URL(answer.body.match(/>(wss:[^<]+)/)?.[1] ?? '').pathname;
    h.script(
      (await fixtureDecisions('fit-forward.convo.yaml')).map((d) =>
        d.action?.type === 'forward' ? { ...d, action: { ...d.action, targetId: 'operator' } } : d,
      ),
    );
    const streamId = randomUUID();
    const unsigned = new WebSocket(local.replace(/^http/, 'ws') + path);
    expect(await new Promise<number>((resolve) => unsigned.once('close', resolve))).toBe(1008);
    const socket = new WebSocket(local.replace(/^http/, 'ws') + path, { headers: wsHeaders(path) });
    ws = socket;
    let heard = 0;
    socket.on('message', (data) => {
      const message = JSON.parse(data.toString());
      if (message.event === 'playAudio') heard++;
      if (message.event === 'checkpoint')
        socket.send(JSON.stringify({ event: 'playedStream', streamId, name: message.name }));
    });
    await waitFor(() => socket.readyState === WebSocket.OPEN);
    socket.send(JSON.stringify({ event: 'start', start: { callId: id, streamId }, extra_headers: ticket }));
    for (let n = 0; n < 3; n++) {
      const before = heard;
      socket.send(JSON.stringify({ event: 'media', streamId, media: { track: 'inbound', payload: 'AQID' } }));
      await waitFor(() => heard > before);
    }
    await waitFor(() => socket.readyState === WebSocket.CLOSED);
    expect(ears.heard.map((line) => line.adapterId)).toEqual(['stt.deepgram', 'stt.deepgram', 'stt.deepgram']);
    expect(ears.keys).toEqual([SPEECH_KEY]);
    expect(fake.recordings.log[0]).toBe('POST Call/{id}/Record/');
    const recorded = [...fake.recordings.made.keys()];
    const dial = await post('action', true, { To: '14155550199' });
    // The recording ended before the operator's phone rings: what they say to each other is not recorded.
    expect(fake.recordings.log.slice(1, 2)).toEqual(['DELETE Call/{id}/Record/']);
    expect(dial.body).toContain(`<Number>${FORWARD_NUMBER}</Number>`);
    expect(dial.body).toContain('confirmKey="1"');
    expect(dial.body).toContain('confirmSound="https://cardea.example.com/hooks/');
    // S11.13 on Plivo: the operator's leg hears the caller's name and reason, found by the A leg's id,
    // by the operator number the leg rang, or as the only call dialling.
    const whisper =
      '<Speak>A call from Riley Sample with Example Publishing about book design project next month; press 1 to take it.</Speak>';
    const operatorLeg = { CallUUID: randomUUID(), From: number };
    expect((await post('confirm', true, { ...operatorLeg, To: '14155550198', DialALegUUID: id })).body).toContain(
      whisper,
    );
    expect((await post('confirm', true, { ...operatorLeg, To: FORWARD_NUMBER.slice(1) })).body).toContain(whisper);
    expect((await post('confirm', true, { ...operatorLeg, To: '14155550198' })).body).toContain(whisper);
    expect((await post('confirm', false, operatorLeg)).status).toBe(403);
    // Cardea places no forwarding test call (J3.50), so there is no answered leg to serve.
    expect((await post('test', true, { CallUUID: randomUUID(), From: number, To: '12025550142' })).status).toBe(404);
    for (const DialAction of ['answer', 'connected'])
      await post('dial', true, { DialAction, DialALegUUID: id, DialBLegUUID: randomUUID() });
    expect((await post('result', true, { DialStatus: 'completed' })).status).toBe(200);
    transport.close();
    // The sound is on this computer, no longer at Plivo, and plays from the call's page.
    expect(recorded).toHaveLength(1);
    const file = join(h.home, 'receptionists', SLUG, 'recordings', `${recorded[0]}.mp3`);
    await waitFor(() => existsSync(file) && fake.recordings.made.size === 0, 10_000);
    const headers = {
      authorization: `Bearer ${readOperatorToken(h.home).reveal()}`,
      'content-type': 'application/json',
    };
    const operator = h.started[0]?.operatorUrl;
    let kept: { id: string; has_audio: boolean } | undefined;
    await vi.waitFor(async () => {
      const list = await fetch(`${operator}/api/v1/operations/calls.list`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ slug: SLUG }),
      });
      kept = ((await list.json()) as { data: { calls: (typeof kept)[] } }).data.calls[0];
      expect(kept?.has_audio).toBe(true);
    }, 10_000);
    const sound = await fetch(`${operator}/api/v1/calls/${SLUG}/${kept?.id}/recording`, { headers });
    expect([sound.status, sound.headers.get('content-type')]).toEqual([200, 'audio/mpeg']);
    expect(Buffer.from(await sound.arrayBuffer())).toEqual(fake.recordings.state.file);
  } finally {
    ws?.terminate();
    await h.close();
  }
});

it('terminal shows Plivo prices before typed confirmation', async () => {
  const fake = carrier();
  const h = fakeInstall();
  try {
    const prompter = scriptedPrompter({
      slug: SLUG,
      brand: 'Example Studio',
      blurb: 'Design consulting.',
      'where.skip': false,
      'adapters.llm': 'llm.openai',
      'llm.openai.API_KEY': MODEL_KEY,
      'screening.fit_criteria': FIT_CRITERIA,
      'forward.number': FORWARD_NUMBER,
      // Enter skips the phone section (B6.6); this person sets it up (PANT-3162).
      'phone.skip': false,
      'reach.phone': true,
      'numbers.plivo.AUTH_ID': CARRIER_SID,
      'numbers.plivo.AUTH_TOKEN': CARRIER_TOKEN,
      'numbers.plivo.number_choice': 'search_and_buy',
      'stt.deepgram.DEEPGRAM_API_KEY': SPEECH_KEY,
      // "Buy a new number" asks for no number before the review (PANT-3162); it is picked from the list.
      'phone.number': `+${number}`,
      'phone.confirm': `+${number}`,
    });
    const init = await h.run(['init'], {
      collect: (answers) => collectAnswers({ registry: h.registry, prompter, answers }),
    });
    expect(init.err).toBe('');
    expect(prompter.shown.join(' ')).toContain('0.50 USD');
    expect(init.out).toContain('phone: ready');
    expect(fake.calls.filter((c) => c === `POST PhoneNumber/${number}/`)).toHaveLength(1);
  } finally {
    await h.close();
  }
});

it('routes known callers before menu, requires opt-in, defaults to owner and rejects forged streams', async () => {
  const { clock, timers } = fakeClock();
  const channels = new Map<string, object>();
  function create(name: string, settings: object) {
    const channel = plivoChannel(
      name,
      settingsSchema.parse(settings),
      {
        clock,
        timers,
        runtime: createCarrierSpeechRuntime({ clock, timers }),
        publicBaseUrl: async () => TEST_PUBLIC_URL,
        contactSalt: async () => name,
        forwardTargets: { resolve: async () => undefined },
        openingLine: async () => name,
        resolveLine: async (slug) => channels.get(slug),
        host: {
          async begin() {
            throw new Error('Unexpected session');
          },
        },
      },
      { listen: vi.fn(), speak: vi.fn() },
      async () => CARRIER_TOKEN,
    );
    channels.set(name, channel);
    return channel;
  }
  const sales = create('sales', { acceptFrom: 'desk' });
  const closed = create('private', {});
  const desk = create('desk', {
    numberE164: `+${number}`,
    callers: { '+14155550123': 'sales' },
    menu: { '1': 'sales', '2': 'private' },
  });
  async function hook(id: string, from: string, digit?: string) {
    const suffix = digit === undefined ? 'voice' : 'menu';
    const path = `/hooks/abc/${suffix}`;
    const params = new URLSearchParams({
      CallUUID: id,
      From: from,
      To: number,
      ...(digit === undefined ? {} : { Digits: digit }),
    });
    params.sort();
    const signature = createHmac('sha256', CARRIER_TOKEN)
      .update(`${TEST_PUBLIC_URL + path}?${[...params].flat().join('')}.nonce`)
      .digest('base64');
    const response = await desk.routeHandlers.http?.[suffix]?.({
      routeId: 'abc',
      method: 'POST',
      path,
      pathSuffix: suffix,
      query: '',
      headers: { 'x-plivo-signature-v3': signature, 'x-plivo-signature-v3-nonce': 'nonce' },
      rawBody: Buffer.from(params.toString()),
    });
    return response?.body;
  }
  try {
    const known = randomUUID();
    expect(await hook(known, '14155550123')).toContain('<Speak>sales</Speak>');
    const forged = new FakeRelayClient();
    desk.routeHandlers.ws?.media?.(forged.socket, {
      method: 'GET',
      path: '/ws/abc/media',
      routeId: 'abc',
      pathSuffix: 'media',
      headers: wsHeaders('/ws/abc/media'),
      query: '',
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    forged.raw(
      JSON.stringify({ event: 'start', start: { callId: known, streamId: 'fake' }, extra_headers: 'ticket=wrong' }),
    );
    await waitFor(() => forged.closeCode === 1008);
    for (const [digit, expected] of [
      ['2', 'busy'],
      ['1', '<Speak>sales</Speak>'],
      ['', '<Speak>desk</Speak>'],
    ] as const) {
      const id = randomUUID();
      expect(await hook(id, '14155550124')).toContain('<GetDigits');
      expect(await hook(id, '14155550124', digit)).toContain(expected);
    }
    expect(sales.activeCalls()).toBe(2);
    expect(closed.activeCalls()).toBe(0);
  } finally {
    await desk.dispose();
    await sales.dispose();
    await closed.dispose();
  }
});
it('pins first match before spending and recovers an ambiguous response without a second purchase', async () => {
  const fake = carrier(true);
  const h = fakeInstall();
  try {
    const init = await h.run(['init', '--answers', plivoAnswers(h)]);
    expect(init.out).toContain('phone: pending');
    expect(init.out + init.err).not.toContain(CARRIER_TOKEN);
    const retry = await h.run(['settings', 'wizard', SLUG, 'phone', '--json'], { confirm: true });
    expect(JSON.parse(retry.out)).toMatchObject({ phone: 'ready' });
    expect(fake.calls.filter((c) => c.startsWith('POST PhoneNumber/'))).toHaveLength(1);
  } finally {
    await h.close();
  }
});
