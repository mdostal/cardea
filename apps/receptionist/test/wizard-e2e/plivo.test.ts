import { createHmac, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import { plivoChannel, settingsSchema } from '../../src/adapters/channel/phone-plivo/adapter.js';
import * as speech from '../../src/adapters/channel/phone-plivo/media.js';
import { plivoNumbers } from '../../src/adapters/numbers/plivo/adapter.js';
import { createCarrierSpeechRuntime } from '../../src/adapters/voice-runtime/carrier-speech/runtime.js';
import { collectAnswers } from '../../src/wizard/setup.js';
import { fixtureDecisions } from '../adapters/phone/helpers.js';
import { TEST_PUBLIC_URL } from '../support/fake-carrier.js';
import { loopbackTransport, waitFor } from '../support/fake-carrier-net.js';
import {
  CARRIER_SID,
  CARRIER_TOKEN,
  FIT_CRITERIA,
  FORWARD_NUMBER,
  fakeInstall,
  MODEL_KEY,
  NO_PHONE,
  SLUG,
  SPEECH_KEY,
} from '../support/fake-providers.js';
import { FakeRelayClient } from '../support/fake-relay.js';
import { fakeClock } from '../support/scripted-conversation.js';
import { scriptedPrompter } from '../wizard/support.js';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const number = '14155550103';
function wsHeaders(path: string) {
  return {
    'x-plivo-signature-v3-nonce': 'socket',
    'x-plivo-signature-v3': createHmac('sha256', CARRIER_TOKEN)
      .update(TEST_PUBLIC_URL.replace('https:', 'wss:') + path + '.socket')
      .digest('base64'),
  };
}
function carrier(loseResponse = false) {
  let purchased = false;
  let app: Record<string, string> = {};
  let attached = false;
  const calls: string[] = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const path = new URL(url).pathname.split('/').slice(4).join('/');
    calls.push(`${init.method} ${path}`);
    const body = JSON.parse(String(init.body ?? '{}'));
    if (!path) return Response.json({ account_type: 'standard' });
    if (path === 'PhoneNumber/')
      return Response.json({ objects: [{ number, voice_enabled: true, monthly_rental_rate: '0.50' }] });
    if (path === 'Number/') return Response.json({ objects: purchased ? [{ number }] : [] });
    if (path === `PhoneNumber/${number}/`) {
      purchased = true;
      if (loseResponse) throw new Error(CARRIER_TOKEN);
      return Response.json({ status: 'fulfilled' });
    }
    if (path === `Number/${number}/`) {
      if (body.app_id === '123') attached = true;
      return Response.json({ application: attached ? '/v1/Account/account/Application/123/' : null });
    }
    if (path === 'Application/' || path === 'Application/123/') {
      if (init.method === 'POST') app = { ...app, ...body };
      return Response.json({ ...app, app_id: '123' });
    }
    throw new Error('Unexpected request');
  });
  return { calls, application: () => app, attached: () => attached };
}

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
  const h = fakeInstall();
  let ws: WebSocket | undefined;
  const audio: Buffer[] = [];
  const lines = [
    'Hello, my name is Riley Sample.',
    'I am calling from Example Publishing.',
    'We have a book design project starting next month.',
  ];
  vi.spyOn(speech, 'deepgram').mockImplementation(() => ({
    listen(receive) {
      return {
        audio(bytes) {
          audio.push(bytes);
          receive(lines.shift() ?? '', true);
        },
        close() {},
      };
    },
    async speak() {
      return Buffer.from([1, 2, 3]);
    },
  }));
  try {
    const answers = plivoAnswers(h);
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
    expect(answer.body).toContain('<Speak>Welcome to our studio.</Speak>');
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
    expect(audio).toHaveLength(3);
    const dial = await post('action', true, { To: '14155550199' });
    expect(dial.body).toContain(`<Number>${FORWARD_NUMBER}</Number>`);
    expect(dial.body).toContain('confirmKey="1"');
    expect(dial.body).toContain('confirmSound="https://cardea.example.com/hooks/');
    // S11.13 on Plivo: the operator's leg hears the caller's name and reason, found by the A leg's id,
    // by the operator number the leg rang, or as the only call dialling.
    const whisper = '<Speak>A call from Riley Sample about book design project next month; press 1 to take it.</Speak>';
    const operatorLeg = { CallUUID: randomUUID(), From: number };
    expect((await post('confirm', true, { ...operatorLeg, To: '14155550198', DialALegUUID: id })).body).toContain(
      whisper,
    );
    expect((await post('confirm', true, { ...operatorLeg, To: FORWARD_NUMBER.slice(1) })).body).toContain(whisper);
    expect((await post('confirm', true, { ...operatorLeg, To: '14155550198' })).body).toContain(whisper);
    expect((await post('confirm', false, operatorLeg)).status).toBe(403);
    // The answered leg of a forwarding test call only waits and hangs up.
    expect((await post('test', true, { CallUUID: randomUUID(), From: number, To: '12025550142' })).body).toBe(
      '<Response><Wait length="3"/><Hangup/></Response>',
    );
    expect((await post('result', true, { DialStatus: 'completed' })).status).toBe(200);
    transport.close();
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
      'adapters.llm': 'llm.openai',
      'llm.openai.API_KEY': MODEL_KEY,
      'screening.fit_criteria': FIT_CRITERIA,
      'forward.number': FORWARD_NUMBER,
      'reach.phone': true,
      'numbers.plivo.AUTH_ID': CARRIER_SID,
      'numbers.plivo.AUTH_TOKEN': CARRIER_TOKEN,
      'numbers.plivo.number_choice': 'search_and_buy',
      'channel.phone-plivo.DEEPGRAM_API_KEY': SPEECH_KEY,
      'phone.number': ['', `+${number}`],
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
function plivoAnswers(h: ReturnType<typeof fakeInstall>) {
  return h.answersFile({
    ...NO_PHONE,
    'reach.phone': true,
    'reach.carrier': 'plivo',
    'numbers.plivo.AUTH_ID_FILE': join(h.scratch, 'carrier.sid'),
    'numbers.plivo.AUTH_TOKEN_FILE': join(h.scratch, 'carrier.token'),
    'numbers.plivo.number_choice': 'search_and_buy',
    'channel.phone-plivo.DEEPGRAM_API_KEY_FILE': join(h.scratch, 'speech.key'),
    'phone.buy': 'first_match',
    'public_address.provider': 'cloudflared',
    'screening.greeting': 'Welcome to our studio.',
  });
}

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
