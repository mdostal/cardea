import { createHmac, randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as vitest from 'vitest';
import { afterEach, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import * as speech from '../../src/adapters/channel/phone-plivo/media.js';
import { signalWireNumbers } from '../../src/adapters/numbers/signalwire/adapter.js';
import { fixtureDecisions } from '../adapters/phone/helpers.js';
import { numbersConformance } from '../conformance/numbers.suite.js';
import { TEST_PUBLIC_URL } from '../support/fake-carrier.js';
import { loopbackTransport, waitFor } from '../support/fake-carrier-net.js';
import { CARRIER_SID, CARRIER_TOKEN, FORWARD_NUMBER, fakeInstall, NO_PHONE } from '../support/fake-providers.js';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const number = '+14155550103';
function carrier() {
  const local = globalThis.fetch;
  let buys = 0;
  const record = { sid: 'number1', phone_number: number, voice_url: '', voice_method: '', status_callback: '' };
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const u = new URL(url);
    if (u.hostname === '127.0.0.1') return local(url, init);
    const root = `https://fixture-space.signalwire.com/api/laml/2010-04-01/Accounts/${CARRIER_SID}`;
    expect(url.startsWith(root)).toBe(true);
    expect(new Headers(init.headers).get('Authorization')).toBe(
      `Basic ${Buffer.from(`${CARRIER_SID}:${CARRIER_TOKEN}`).toString('base64')}`,
    );
    const path = url.slice(root.length).split('?')[0];
    const form = new URLSearchParams(String(init.body));
    if (!path) return Response.json({ type: 'Full', status: 'active' });
    if (path === '/AvailablePhoneNumbers/US/Local')
      return Response.json({ available_phone_numbers: [{ phone_number: number, capabilities: { voice: true } }] });
    if (path === '/IncomingPhoneNumbers') {
      if (init.method !== 'POST') return Response.json({ incoming_phone_numbers: buys ? [record] : [] });
      expect(form.get('PhoneNumber')).toBe(number);
      buys++;
      return Response.json(record);
    }
    if (path === '/IncomingPhoneNumbers/number1') {
      if (init.method === 'POST') {
        record.voice_url = form.get('VoiceUrl') ?? '';
        record.voice_method = form.get('VoiceMethod') ?? '';
        record.status_callback = form.get('StatusCallback') ?? '';
      }
      return Response.json(record);
    }
    return new Response(null, { status: 404 });
  });
  return { record, buys: () => buys };
}
it('requires exact confirmation and refuses a Space that could redirect credentials', async () => {
  const fake = carrier();
  await expect(
    signalWireNumbers('fixture-space', CARRIER_SID, CARRIER_TOKEN).buy(number, { e164: '+14155550199' }),
  ).rejects.toMatchObject({ kind: 'confirmation' });
  expect(fake.buys()).toBe(0);
  await expect(signalWireNumbers('example.org/', CARRIER_SID, CARRIER_TOKEN).connect()).rejects.toMatchObject({
    kind: 'auth',
  });
});
it.each([
  ['PCMU@8000h', '1'],
  ['L16@16000h', '1'],
  ['PCMU@8000h', '2'],
])('buys, binds, screens and whispers over %s with operator key %s', async (codec, digit) => {
  const linear = codec.startsWith('L16');
  const fake = carrier();
  const h = fakeInstall();
  let ws: WebSocket | undefined;
  const audio: Buffer[] = [];
  const lines = [
    'Hello, my name is Riley Sample.',
    'I am calling from Example Publishing.',
    'We have another phase of our current book design project, starting next month.',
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
    writeFileSync(join(h.scratch, 'space'), 'fixture-space', { mode: 0o600 });
    const signingKey = randomUUID();
    writeFileSync(join(h.scratch, 'signing'), signingKey, { mode: 0o600 });
    const answers = h.answersFile({
      ...NO_PHONE,
      'reach.phone': true,
      'reach.carrier': 'signalwire',
      'numbers.signalwire.SPACE_FILE': join(h.scratch, 'space'),
      'numbers.signalwire.PROJECT_ID_FILE': join(h.scratch, 'carrier.sid'),
      'numbers.signalwire.API_TOKEN_FILE': join(h.scratch, 'carrier.token'),
      'numbers.signalwire.number_choice': 'search_and_buy',
      'channel.phone-signalwire.SIGNING_KEY_FILE': join(h.scratch, 'signing'),
      'channel.phone-signalwire.DEEPGRAM_API_KEY_FILE': join(h.scratch, 'speech.key'),
      'channel.phone-signalwire.codec': codec,
      'phone.buy': 'first_match',
      'public_address.provider': 'cloudflared',
      'screening.greeting': 'Welcome to our studio.',
    });
    const init = await h.run(['init', '--answers', answers]);
    expect(init.err).toBe('');
    expect((await h.run(['doctor', '--json'])).out).toContain('C attestation');
    expect(init.out).toContain('phone: ready');
    expect((await h.run(['start'])).err).toBe('');
    expect(fake.buys()).toBe(1);
    const voice = fake.record.voice_url;
    expect(fake.record.voice_method).toBe('POST');
    const local = h.started[0]?.publicUrl ?? '';
    const transport = loopbackTransport(local);
    const id = randomUUID();
    const post = (suffix: string, valid = true, more: Record<string, string> = {}) => {
      const params = new URLSearchParams({ CallSid: id, To: number, From: '14155550123', ...more });
      params.sort();
      const path = new URL(voice).pathname.replace(/voice$/, suffix);
      const canonical = `${TEST_PUBLIC_URL + path}${[...params].flat().join('')}`;
      const signature = createHmac('sha1', valid ? signingKey : CARRIER_TOKEN)
        .update(canonical)
        .digest('base64');
      return transport.post({
        path,
        pathSuffix: suffix,
        query: '',
        body: params.toString(),
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          'x-signalwire-signature': signature,
        },
      });
    };
    expect((await post('voice', false)).status).toBe(403);
    const answer = await post('voice');
    expect(answer.body).toContain('<Say>Welcome to our studio.</Say>');
    expect(answer.body).toContain('<Connect><Stream');
    expect(answer.body).toContain(`codec="${codec}"`);
    const ticket = answer.body.match(/authorizationBearerToken="([^"]+)"/)?.[1];
    const path = new URL(answer.body.match(/url="(wss:[^"]+)/)?.[1] ?? '').pathname;
    h.script(
      (await fixtureDecisions('fit-forward.convo.yaml')).map((d) =>
        d.action?.type === 'forward' ? { ...d, action: { ...d.action, targetId: 'operator' } } : d,
      ),
    );
    const streamId = randomUUID();
    const unsigned = new WebSocket(local.replace(/^http/, 'ws') + path);
    expect(await new Promise<number>((resolve) => unsigned.once('close', resolve))).toBe(1008);
    const socket = new WebSocket(local.replace(/^http/, 'ws') + path, {
      headers: { authorization: `Bearer ${ticket}` },
    });
    ws = socket;
    let heard = 0;
    socket.on('message', (data) => {
      const message = JSON.parse(data.toString());
      if (message.event === 'media') {
        expect(message.streamSid).toBe(streamId);
        expect(Buffer.from(message.media.payload, 'base64')).toHaveLength(linear ? 12 : 3);
        heard++;
      }
      if (message.event === 'mark')
        socket.send(JSON.stringify({ event: 'mark', streamSid: streamId, mark: message.mark }));
    });
    await waitFor(() => socket.readyState === WebSocket.OPEN);
    socket.send(JSON.stringify({ event: 'connected' }));
    socket.send(
      JSON.stringify({
        event: 'start',
        start: {
          callSid: id,
          streamSid: streamId,
          mediaFormat: {
            encoding: linear ? 'audio/x-L16' : 'audio/x-mulaw',
            channels: 1,
            sampleRate: linear ? 16000 : 8000,
          },
        },
      }),
    );
    for (let n = 0; n < 3; n++) {
      const before = heard;
      socket.send(
        JSON.stringify({
          event: 'media',
          streamSid: streamId,
          media: { track: 'inbound', payload: linear ? 'AAAAAAAAAAAAAAAA' : 'AQID' },
        }),
      );
      await waitFor(() => heard > before);
    }
    await waitFor(() => socket.readyState === WebSocket.CLOSED);
    expect(audio).toHaveLength(3);
    const dial = await post('action', true, { To: '14155550199' });
    expect(dial.body).toContain(`>${FORWARD_NUMBER}</Number>`);
    expect(dial.body).toContain('/confirm');
    expect(audio[0]).toEqual(linear ? Buffer.from([255, 255, 255]) : Buffer.from([1, 2, 3]));
    const leg = { CallSid: randomUUID(), ParentCallSid: id, To: FORWARD_NUMBER };
    const prompt = await post('confirm', true, leg);
    expect(prompt.body).toContain('<Gather');
    expect(prompt.body).toContain(
      'A call from Riley Sample with Example Publishing about book design project next month; press 1 to take it.',
    );
    expect((await post('accept', true, { ...leg, CallSid: randomUUID(), Digits: '1' })).body).toContain('<Hangup');
    const accepted = await post('accept', true, { ...leg, Digits: digit });
    if (digit === '2') {
      expect(accepted.body).toContain('<Hangup');
      const fallback = await post('result', true, { DialCallStatus: 'completed' });
      expect(fallback.body).toContain('<Connect><Stream');
      expect(fallback.body).not.toContain(ticket);
    } else {
      expect(accepted.body).toContain('<Response/>');
      expect((await post('result', true, { DialCallStatus: 'completed' })).body).toContain('<Hangup');
    }
    transport.close();
  } finally {
    ws?.terminate();
    await h.close();
  }
});
numbersConformance(
  {
    id: 'numbers.signalwire (fake HTTP)',
    async create() {
      carrier();
      return signalWireNumbers('fixture-space', CARRIER_SID, CARRIER_TOKEN);
    },
  },
  vitest,
);
