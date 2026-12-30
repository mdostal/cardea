// PANT-3024: Telnyx calls and numbers against a fake Telnyx. The fake signs every callback and the
// stream handshake with its own Ed25519 key, as Telnyx does, and serves the v2 numbers API.
import { generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as vitest from 'vitest';
import { afterEach, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import * as speech from '../../src/adapters/channel/phone-plivo/media.js';
import { telnyxDescriptor } from '../../src/adapters/channel/phone-telnyx/descriptor.js';
import { signedBy } from '../../src/adapters/channel/phone-telnyx/protocol.js';
import { telnyxNumbers } from '../../src/adapters/numbers/telnyx/adapter.js';
import { createAdapterMechanism } from '../../src/core/main.js';
import { buildWizardPlan } from '../../src/wizard/plan.js';
import { presetOf } from '../../src/wizard/steps/core.js';
import { fixtureDecisions } from '../adapters/phone/helpers.js';
import { numbersConformance } from '../conformance/numbers.suite.js';
import { loopbackTransport, waitFor } from '../support/fake-carrier-net.js';
import { FORWARD_NUMBER, fakeInstall, NO_PHONE } from '../support/fake-providers.js';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const number = '+14155550103';
const API_KEY = 'KEY-telnyx-fixture-0000000000000000';
const keys = generateKeyPairSync('ed25519');
/** The public key as the portal shows it: base64 of the raw 32 bytes. */
const PUBLIC_KEY = keys.publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64');
const signed = (payload: string, at = Math.floor(Date.now() / 1000)) => ({
  'telnyx-timestamp': String(at),
  'telnyx-signature-ed25519': sign(null, Buffer.from(`${at}|${payload}`), keys.privateKey).toString('base64'),
});

function telnyx() {
  const local = globalThis.fetch;
  let buys = 0;
  let apps = 0;
  const owned: { id: string; phone_number: string; connection_id: string | null }[] = [];
  const texml: Record<string, string>[] = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const u = new URL(url);
    if (u.hostname === '127.0.0.1') return local(url, init);
    expect(u.origin + u.pathname.slice(0, 4)).toBe('https://api.telnyx.com/v2/');
    expect(new Headers(init.headers).get('Authorization')).toBe(`Bearer ${API_KEY}`);
    const path = u.pathname.slice(3);
    const method = init.method ?? 'GET';
    const body = init.body ? JSON.parse(String(init.body)) : {};
    const q = (name: string) => u.searchParams.get(name);
    if (path === '/balance') return Response.json({ data: { balance: '10.00', currency: 'USD' } });
    if (path === '/available_phone_numbers') {
      expect(q('filter[country_code]')).toBe('US');
      expect(q('filter[features]')).toBe('voice');
      const rows = [number, '+14155550104', '+14155550105'].map((phone_number) => ({
        phone_number,
        region_information: [{ region_type: 'rate_center', region_name: 'SAN FRANCISCO' }],
        cost_information: { upfront_cost: '1.00', monthly_cost: '1.00', currency: 'USD' },
        features: [{ name: 'voice' }, { name: 'sms' }],
      }));
      return Response.json({ data: rows.slice(0, Number(q('filter[limit]'))) });
    }
    if (path === '/number_orders' && method === 'POST') {
      const phone_number = body.phone_numbers?.[0]?.phone_number;
      buys++;
      if (!owned.some((row) => row.phone_number === phone_number))
        owned.push({ id: String(1000 + buys), phone_number, connection_id: null });
      return Response.json({ data: { id: randomUUID(), status: 'success', phone_numbers: body.phone_numbers } });
    }
    if (path === '/phone_numbers') {
      const filter = q('filter[phone_number]');
      return Response.json({
        data: owned.filter((row) => !filter || row.phone_number === filter),
        meta: { total_pages: 1 },
      });
    }
    const row = owned.find((one) => path === `/phone_numbers/${one.id}`);
    if (row) {
      if (method === 'PATCH') row.connection_id = body.connection_id;
      return Response.json({ data: row });
    }
    if (path === '/texml_applications') {
      if (method === 'POST') {
        expect(body.friendly_name).toMatch(/^Cardea-[a-f\d]{24}$/);
        const app = { ...body, id: String(9000 + ++apps) };
        texml.push(app);
        return Response.json({ data: app });
      }
      return Response.json({ data: texml.filter((app) => app.friendly_name === q('filter[friendly_name]')) });
    }
    const app = texml.find((one) => path === `/texml_applications/${one.id}`);
    if (app) {
      if (method === 'PATCH') Object.assign(app, body);
      return Response.json({ data: app });
    }
    return Response.json({ errors: [{ code: '10005' }] }, { status: 404 });
  });
  return { owned, texml, buys: () => buys, apps: () => apps };
}

it('requires exact confirmation, binds through one TeXML application and lists the binding', async () => {
  const fake = telnyx();
  const numbers = telnyxNumbers(API_KEY);
  await expect(numbers.buy(number, { e164: '+14155550199' })).rejects.toMatchObject({ kind: 'confirmation' });
  expect(fake.buys()).toBe(0);
  expect(() => telnyxNumbers('')).toThrow();
  const bought = await numbers.buy(number, { e164: number });
  const voiceUrl = 'https://cardea.example.com/hooks/voice';
  await numbers.bind(bought.numberId, { voiceUrl });
  await numbers.bind(bought.numberId, { voiceUrl });
  expect(fake.apps()).toBe(1);
  expect(fake.texml[0]).toMatchObject({ voice_url: voiceUrl, voice_method: 'post' });
  expect(await numbers.list()).toEqual([{ numberId: bought.numberId, e164: number, boundTo: voiceUrl }]);
  // A new tunnel address updates the same application.
  await numbers.bind(bought.numberId, { voiceUrl: 'https://other.example.com/hooks/voice' });
  expect(fake.apps()).toBe(1);
  expect(fake.texml[0]?.voice_url).toBe('https://other.example.com/hooks/voice');
});

it('checks the Ed25519 signature, its age and the key', () => {
  const body = 'CallSid=v3%3Aabc&To=%2B14155550103';
  const req = (headers: Record<string, string>) => ({ headers }) as never;
  expect(signedBy(req(signed(body)), body, PUBLIC_KEY)).toBe(true);
  expect(signedBy(req(signed(body)), `${body}&x=1`, PUBLIC_KEY)).toBe(false);
  expect(signedBy(req(signed(body, Math.floor(Date.now() / 1000) - 600)), body, PUBLIC_KEY)).toBe(false);
  const other = generateKeyPairSync('ed25519').publicKey.export({ format: 'der', type: 'spki' }).subarray(-32);
  expect(signedBy(req(signed(body)), body, other.toString('base64'))).toBe(false);
  expect(signedBy(req(signed(body)), body, undefined)).toBe(false);
  expect(signedBy(req({}), body, PUBLIC_KEY)).toBe(false);
});

it('warns about the tier prefix in the calls step and the transfer price in the forward step', async () => {
  const answers = {
    'phone.skip': false,
    'reach.phone': true,
    'reach.carrier': 'telnyx',
    'adapters.channel': 'channel.phone-telnyx',
    'adapters.numbers': 'numbers.telnyx',
  } as const;
  const plan = buildWizardPlan(createAdapterMechanism({ env: {} }).registry, presetOf(answers), answers);
  const help = (id: string) => plan.steps.find((step) => step.id === id)?.help ?? '';
  expect(plan.steps.find((step) => step.id === 'adapters.channel')?.fields[0]).toMatchObject({
    default: 'channel.phone-telnyx',
    silent: true,
  });
  expect(help('channel.phone-telnyx.calls')).toContain('This is an automated call generated on the Telnyx platform');
  expect(help('forward_target')).toContain('$0.10 for each transfer');
  // Another carrier's forward step names no price.
  const plivo = { ...answers, 'reach.carrier': 'plivo', 'adapters.channel': 'channel.phone-plivo' } as const;
  const other = buildWizardPlan(createAdapterMechanism({ env: {} }).registry, presetOf(plivo), plivo);
  expect(other.steps.find((step) => step.id === 'forward_target')?.help).not.toContain('$0.10');
  const doctor = await telnyxDescriptor().doctor?.({ hasSecret: async () => true } as never);
  expect(JSON.stringify(doctor)).toContain('$0.10');
  expect(JSON.stringify(doctor)).toContain('Verified tier');
});

it.each([
  ['1', true],
  ['2', true],
  ['1', false],
])('buys, binds, screens and whispers with operator key %s (whisper names its parent: %s)', async (digit, parent) => {
  const fake = telnyx();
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
    writeFileSync(join(h.scratch, 'telnyx.key'), API_KEY, { mode: 0o600 });
    writeFileSync(join(h.scratch, 'telnyx.public'), PUBLIC_KEY, { mode: 0o600 });
    const answers = h.answersFile({
      ...NO_PHONE,
      'reach.phone': true,
      'reach.carrier': 'telnyx',
      'numbers.telnyx.API_KEY_FILE': join(h.scratch, 'telnyx.key'),
      'numbers.telnyx.number_choice': 'search_and_buy',
      'channel.phone-telnyx.PUBLIC_KEY_FILE': join(h.scratch, 'telnyx.public'),
      'channel.phone-telnyx.DEEPGRAM_API_KEY_FILE': join(h.scratch, 'speech.key'),
      'channel.phone-telnyx.codec': 'PCMU@8000h',
      'phone.buy': 'first_match',
      'public_address.provider': 'cloudflared',
      'screening.greeting': 'Welcome to our studio.',
    });
    const init = await h.run(['init', '--answers', answers]);
    expect(init.err).toBe('');
    expect((await h.run(['doctor', '--json'])).out).toContain('Verified tier');
    expect(init.out).toContain('phone: ready');
    expect((await h.run(['start'])).err).toBe('');
    expect(fake.buys()).toBe(1);
    const voice = fake.texml[0]?.voice_url ?? '';
    expect(fake.owned[0]?.connection_id).toBe(fake.texml[0]?.id);
    const local = h.started[0]?.publicUrl ?? '';
    const transport = loopbackTransport(local);
    const id = `v3:${randomUUID()}`;
    const post = (suffix: string, valid = true, more: Record<string, string> = {}) => {
      const body = new URLSearchParams({ CallSid: id, To: number, From: '+14155550123', ...more }).toString();
      const path = new URL(voice).pathname.replace(/voice$/, suffix);
      const headers = signed(body);
      if (!valid) headers['telnyx-signature-ed25519'] = signed(`${body}x`)['telnyx-signature-ed25519'];
      return transport.post({
        path,
        pathSuffix: suffix,
        query: '',
        body,
        headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers },
      });
    };
    expect((await post('voice', false)).status).toBe(403);
    const answer = await post('voice');
    expect(answer.body).toContain('<Say>Welcome to our studio.</Say>');
    expect(answer.body).toContain('<Connect><Stream');
    expect(answer.body).toContain('bidirectionalMode="rtp"');
    expect(answer.body).toContain('bidirectionalCodec="PCMU"');
    const streamUrl = answer.body.match(/url="(wss:[^"]+)"/)?.[1] ?? '';
    const ticket = new URL(streamUrl).searchParams.get('ticket');
    expect(ticket).toMatch(/^[a-f\d]{48}$/);
    const { pathname, search } = new URL(streamUrl);
    const socketUrl = local.replace(/^http/, 'ws') + pathname + search;
    h.script(
      (await fixtureDecisions('fit-forward.convo.yaml')).map((d) =>
        d.action?.type === 'forward' ? { ...d, action: { ...d.action, targetId: 'operator' } } : d,
      ),
    );
    // Unsigned, or signed for another URL: refused before any audio.
    for (const headers of [{}, signed(`${streamUrl}0`)]) {
      const refused = new WebSocket(socketUrl, { headers });
      expect(await new Promise<number>((resolve) => refused.once('close', resolve))).toBe(1008);
    }
    const streamId = randomUUID();
    const socket = new WebSocket(socketUrl, { headers: signed(streamUrl) });
    ws = socket;
    let heard = 0;
    socket.on('message', (data) => {
      const message = JSON.parse(data.toString());
      if (message.event === 'media') {
        expect(Buffer.from(message.media.payload, 'base64')).toHaveLength(3);
        heard++;
      }
      if (message.event === 'mark')
        socket.send(JSON.stringify({ event: 'mark', stream_id: streamId, mark: message.mark }));
    });
    await waitFor(() => socket.readyState === WebSocket.OPEN);
    socket.send(JSON.stringify({ event: 'connected', version: '1.0.0' }));
    socket.send(
      JSON.stringify({
        event: 'start',
        sequence_number: '1',
        stream_id: streamId,
        start: {
          call_control_id: id,
          media_format: { encoding: 'PCMU', sample_rate: 8000, channels: 1 },
        },
      }),
    );
    for (let n = 0; n < 3; n++) {
      const before = heard;
      socket.send(
        JSON.stringify({ event: 'media', stream_id: streamId, media: { track: 'inbound', payload: 'AQID' } }),
      );
      await waitFor(() => heard > before);
    }
    await waitFor(() => socket.readyState === WebSocket.CLOSED);
    expect(audio).toHaveLength(3);
    expect(audio[0]).toEqual(Buffer.from([1, 2, 3]));
    const dial = await post('action');
    expect(dial.body).toContain(`>${FORWARD_NUMBER}</Number>`);
    expect(dial.body).toContain('/confirm');
    // The whisper leg: Telnyx's request for the <Number url> document.
    const leg = { CallSid: `v3:${randomUUID()}`, To: FORWARD_NUMBER, ...(parent ? { ParentCallSid: id } : {}) };
    const prompt = await post('confirm', true, leg);
    expect(prompt.body).toContain('<Gather');
    expect(prompt.body).toContain(
      'A call from Riley Sample with Example Publishing about book design project next month; press 1 to take it.',
    );
    expect((await post('confirm', true, leg)).body).toContain('<Hangup');
    expect((await post('accept', true, { ...leg, CallSid: `v3:${randomUUID()}`, Digits: '1' })).body).toContain(
      '<Hangup',
    );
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
    id: 'numbers.telnyx (fake HTTP)',
    async create() {
      telnyx();
      return telnyxNumbers(API_KEY);
    },
  },
  vitest,
);
