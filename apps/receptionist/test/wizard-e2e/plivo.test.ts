import { createHmac, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import * as speech from '../../src/adapters/channel/phone-plivo/media.js';
import { plivoNumbers } from '../../src/adapters/numbers/plivo/adapter.js';
import { fixtureDecisions } from '../adapters/phone/helpers.js';
import { TEST_PUBLIC_URL } from '../support/fake-carrier.js';
import { loopbackTransport, waitFor } from '../support/fake-carrier-net.js';
import { CARRIER_TOKEN, FORWARD_NUMBER, fakeInstall, NO_PHONE } from '../support/fake-providers.js';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const number = '14155550103';
function carrier() {
  let app: Record<string, string> = {};
  let attached = false;
  const calls: string[] = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const path = new URL(url).pathname.split('/').slice(4).join('/');
    calls.push(init.method + ' ' + path);
    const body = JSON.parse(String(init.body ?? '{}'));
    if (!path) return Response.json({ account_type: 'standard' });
    if (path === 'PhoneNumber/')
      return Response.json({ objects: [{ number, voice_enabled: true, monthly_rental_rate: '0.50' }] });
    if (path === 'Number/') return Response.json({ objects: [] });
    if (path === 'PhoneNumber/' + number + '/') return Response.json({ status: 'fulfilled' });
    if (path === 'Number/' + number + '/') {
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
  await expect(numbers.buy('+' + number, { e164: '+14155550104' })).rejects.toMatchObject({ kind: 'confirmation' });
  expect(fake.calls).toEqual([]);
  for (const host of ['one', 'one', 'two'])
    await numbers.bind(number, { voiceUrl: `https://${host}.example.com/hooks/abc/voice` });
  expect(fake.calls.filter((c) => c.startsWith('POST'))).toEqual([
    'POST Application/',
    'POST Number/' + number + '/',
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
    const answers = h.answersFile({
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
    const init = await h.run(['init', '--answers', answers]);
    expect(init.err).toBe('');
    expect(init.out).toContain('phone: ready');
    expect((await h.run(['start'])).err).toBe('');
    expect(fake.calls.filter((c) => c === 'POST PhoneNumber/' + number + '/')).toHaveLength(1);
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
      const canonical = TEST_PUBLIC_URL + path + '?' + [...params].flat().join('') + '.nonce';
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
    const socket = new WebSocket(local.replace(/^http/, 'ws') + path);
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
    expect((await post('result', true, { DialStatus: 'completed' })).status).toBe(200);
    transport.close();
  } finally {
    ws?.terminate();
    await h.close();
  }
});
