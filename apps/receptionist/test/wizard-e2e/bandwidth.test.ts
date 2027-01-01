// PANT-3026: Bandwidth calls and numbers against a fake Bandwidth. The fake serves the XML numbers API
// behind OAuth2 client credentials, and sends JSON callbacks and the stream handshake with the HTTP
// Basic credentials Cardea set on its voice application and verbs, as Bandwidth does.
import { randomBytes, randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as vitest from 'vitest';
import { afterEach, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import { bandwidthDescriptor } from '../../src/adapters/channel/phone-bandwidth/descriptor.js';
import { authorized, CALLBACK_USER, callbackPassword } from '../../src/adapters/channel/phone-bandwidth/protocol.js';
import * as speech from '../../src/adapters/channel/phone-plivo/media.js';
import { bandwidthNumbers } from '../../src/adapters/numbers/bandwidth/adapter.js';
import { numbersBandwidth } from '../../src/adapters/numbers/bandwidth/descriptor.js';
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
const ACCOUNT = {
  accountId: '9900001',
  clientId: 'client-bandwidth-fixture',
  clientSecret: 'secret-bandwidth-fixture-000000000000',
  subAccountId: '12345',
  locationId: '67890',
};
const PASSWORD = callbackPassword(ACCOUNT.clientSecret) ?? '';
const basic = (user: string, password: string) => `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}`;
const text = (xml: string, tag: string) => xml.match(new RegExp(`<${tag}>([^<]*)</${tag}>`))?.[1];
const xml = (body: string, status = 200) =>
  new Response(`<?xml version="1.0" encoding="UTF-8"?>${body}`, {
    status,
    headers: { 'content-type': 'application/xml' },
  });

function bandwidth() {
  const local = globalThis.fetch;
  let tokens = 0;
  let orders = 0;
  const owned: string[] = [];
  const apps: Record<string, string | undefined>[] = [];
  let linked: string | undefined;
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const u = new URL(url);
    if (u.hostname === '127.0.0.1') return local(url, init);
    expect(u.origin).toBe('https://api.bandwidth.com');
    const headers = new Headers(init.headers);
    const method = init.method ?? 'GET';
    const body = init.body ? String(init.body) : '';
    if (u.pathname === '/api/v1/oauth2/token') {
      expect(method).toBe('POST');
      expect(body).toBe('grant_type=client_credentials');
      if (headers.get('authorization') !== basic(ACCOUNT.clientId, ACCOUNT.clientSecret))
        return Response.json({ error: 'invalid_client' }, { status: 401 });
      tokens++;
      return Response.json({ access_token: `token-${tokens}`, token_type: 'Bearer', expires_in: 3600 });
    }
    expect(headers.get('authorization')).toMatch(/^Bearer token-\d+$/);
    const prefix = `/api/accounts/${ACCOUNT.accountId}/`;
    expect(u.pathname.startsWith(prefix)).toBe(true);
    const path = u.pathname.slice(prefix.length);
    const location = `sites/${ACCOUNT.subAccountId}/sippeers/${ACCOUNT.locationId}`;
    if (path === location)
      return xml(`<SipPeerResponse><SipPeer><PeerId>${ACCOUNT.locationId}</PeerId></SipPeer></SipPeerResponse>`);
    if (path === 'availableNumbers') {
      const area = u.searchParams.get('areaCode') ?? u.searchParams.get('npaNxx')?.slice(0, 3) ?? '415';
      const rows = ['5550103', '5550104', '5550105'].map((n) => `${area}${n}`);
      const found = rows.slice(0, Number(u.searchParams.get('quantity')));
      return xml(
        `<SearchResult><ResultCount>${found.length}</ResultCount><TelephoneNumberList>${found.map((n) => `<TelephoneNumber>${n}</TelephoneNumber>`).join('')}</TelephoneNumberList></SearchResult>`,
      );
    }
    if (path === 'orders' && method === 'POST') {
      expect(text(body, 'SiteId')).toBe(ACCOUNT.subAccountId);
      expect(text(body, 'PeerId')).toBe(ACCOUNT.locationId);
      const tn = `+1${text(body, 'TelephoneNumber')}`;
      orders++;
      if (!owned.includes(tn)) owned.push(tn);
      return xml(
        `<OrderResponse><Order><id>order-${orders}</id></Order><OrderStatus>RECEIVED</OrderStatus></OrderResponse>`,
        201,
      );
    }
    if (/^orders\/order-\d+$/.test(path))
      return xml('<OrderResponse><OrderStatus>COMPLETE</OrderStatus></OrderResponse>');
    if (path === `${location}/tns`)
      return xml(
        `<SipPeerTelephoneNumbersResponse><SipPeerTelephoneNumbers>${owned.map((n) => `<SipPeerTelephoneNumber><FullNumber>${n.slice(2)}</FullNumber></SipPeerTelephoneNumber>`).join('')}</SipPeerTelephoneNumbers></SipPeerTelephoneNumbersResponse>`,
      );
    if (path === `${location}/products/origination/settings`) {
      if (method === 'POST') {
        linked = text(body, 'HttpVoiceV2AppId');
        expect(text(body, 'VoiceProtocol')).toBe('HTTP');
      }
      if (!linked) return xml('<ResponseStatus><ErrorCode>404</ErrorCode></ResponseStatus>', 404);
      return xml(
        `<SipPeerOriginationSettingsResponse><SipPeerOriginationSettings><VoiceProtocol>HTTP</VoiceProtocol><HttpSettings><HttpVoiceV2AppId>${linked}</HttpVoiceV2AppId></HttpSettings></SipPeerOriginationSettings></SipPeerOriginationSettingsResponse>`,
      );
    }
    const fields = (doc: string) =>
      Object.fromEntries(
        [
          'ServiceType',
          'AppName',
          'CallInitiatedCallbackUrl',
          'CallInitiatedMethod',
          'CallStatusCallbackUrl',
          'UserId',
          'Password',
        ].flatMap((tag) => (text(doc, tag) === undefined ? [] : [[tag, text(doc, tag)?.replaceAll('&amp;', '&')]])),
      );
    // The password is write-only: the response names the user only.
    const shown = (app: Record<string, string | undefined>) =>
      xml(
        `<ApplicationProvisioningResponse><Application><ApplicationId>${app.ApplicationId}</ApplicationId><ServiceType>${app.ServiceType}</ServiceType><CallInitiatedCallbackUrl>${app.CallInitiatedCallbackUrl}</CallInitiatedCallbackUrl>${app.CallStatusCallbackUrl ? `<CallStatusCallbackUrl>${app.CallStatusCallbackUrl}</CallStatusCallbackUrl>` : ''}<CallbackCreds><UserId>${app.UserId}</UserId></CallbackCreds></Application></ApplicationProvisioningResponse>`,
      );
    if (path === 'applications' && method === 'POST') {
      const app = { ...fields(body), ApplicationId: randomUUID() };
      apps.push(app);
      return shown(app);
    }
    const app = apps.find((one) => path === `applications/${one.ApplicationId}`);
    if (app) {
      if (method === 'PATCH') Object.assign(app, fields(body));
      return shown(app);
    }
    return xml('<ResponseStatus><ErrorCode>404</ErrorCode></ResponseStatus>', 404);
  });
  return { owned, apps, linked: () => linked, orders: () => orders, tokens: () => tokens };
}

it('orders only on exact confirmation, links one voice application and lists the binding', async () => {
  const fake = bandwidth();
  const numbers = bandwidthNumbers(ACCOUNT);
  expect(numbers.pricesOnRequest).toBe(true);
  await expect(numbers.buy(number, { e164: '+14155550199' })).rejects.toMatchObject({ kind: 'confirmation' });
  expect(fake.orders()).toBe(0);
  expect(() => bandwidthNumbers({ ...ACCOUNT, accountId: '../x' })).toThrow();
  await expect(bandwidthNumbers({ ...ACCOUNT, clientSecret: 'wrong' }).list()).rejects.toMatchObject({ kind: 'auth' });
  // No price on any offer: Bandwidth quotes them on request.
  const { offers } = await numbers.search({ country: 'US', areaCode: '415', limit: 2 });
  expect(offers.map((offer) => offer.e164)).toEqual([number, '+14155550104']);
  expect(offers.every((offer) => offer.monthlyPrice === undefined)).toBe(true);
  await expect(numbers.search({ country: 'GB', limit: 2 })).rejects.toMatchObject({ kind: 'invalid' });
  const bought = await numbers.buy(number, { e164: number });
  const voiceUrl = 'https://cardea.example.com/hooks/voice';
  await numbers.bind(bought.numberId, { voiceUrl });
  await numbers.bind(bought.numberId, { voiceUrl });
  expect(fake.apps).toHaveLength(1);
  expect(fake.linked()).toBe(fake.apps[0]?.ApplicationId);
  expect(fake.apps[0]).toMatchObject({
    ServiceType: 'Voice-V2',
    CallInitiatedCallbackUrl: voiceUrl,
    CallInitiatedMethod: 'POST',
    UserId: CALLBACK_USER,
    Password: PASSWORD,
  });
  expect(await numbers.list()).toEqual([{ numberId: number, e164: number, boundTo: voiceUrl }]);
  // A new tunnel address updates the same application; one token serves every request.
  await numbers.bind(bought.numberId, { voiceUrl: 'https://other.example.com/hooks/voice' });
  expect(fake.apps).toHaveLength(1);
  expect(fake.apps[0]?.CallInitiatedCallbackUrl).toBe('https://other.example.com/hooks/voice');
  expect(fake.tokens()).toBe(1);
});

it('checks the Basic credentials of a callback', () => {
  const req = (authorization?: string) => ({ headers: authorization ? { authorization } : {} }) as never;
  expect(PASSWORD).toMatch(/^[a-f\d]{32}$/);
  expect(authorized(req(basic(CALLBACK_USER, PASSWORD)), PASSWORD)).toBe(true);
  expect(authorized(req(basic(CALLBACK_USER, `${PASSWORD}0`)), PASSWORD)).toBe(false);
  expect(authorized(req(basic('someone', PASSWORD)), PASSWORD)).toBe(false);
  expect(authorized(req(basic(CALLBACK_USER, PASSWORD)), undefined)).toBe(false);
  expect(authorized(req(), PASSWORD)).toBe(false);
  expect(callbackPassword('another secret')).not.toBe(PASSWORD);
});

it('the wizard says number prices are on request', async () => {
  const answers = {
    'phone.skip': false,
    'reach.phone': true,
    'reach.carrier': 'bandwidth',
    'adapters.channel': 'channel.phone-bandwidth',
    'adapters.numbers': 'numbers.bandwidth',
  } as const;
  const plan = buildWizardPlan(createAdapterMechanism({ env: {} }).registry, presetOf(answers), answers);
  expect(plan.steps.find((step) => step.id === 'adapters.channel')?.fields[0]).toMatchObject({
    default: 'channel.phone-bandwidth',
    silent: true,
  });
  expect(plan.steps.find((step) => step.id === 'numbers.bandwidth.number')?.help).toContain('quoted on request');
  const carrier = plan.steps.flatMap((step) => step.fields).find((field) => field.name === 'reach.carrier');
  expect(carrier?.options?.find((option) => option.value === 'bandwidth')?.about).toContain('on request');
  expect(numbersBandwidth.summary).toContain('on request');
  const doctor = await bandwidthDescriptor().doctor?.({ hasSecret: async () => false } as never);
  expect(JSON.stringify(doctor)).toContain('CLIENT_SECRET');
});

it.each([
  ['1', true],
  ['2', true],
  ['1', false],
])('buys, binds, screens and whispers with operator key %s (whisper names its parent: %s)', async (digit, parent) => {
  const fake = bandwidth();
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
    const files: Record<string, string> = {};
    for (const [name, value] of Object.entries({
      ACCOUNT_ID: ACCOUNT.accountId,
      CLIENT_ID: ACCOUNT.clientId,
      CLIENT_SECRET: ACCOUNT.clientSecret,
      SUB_ACCOUNT_ID: ACCOUNT.subAccountId,
      LOCATION_ID: ACCOUNT.locationId,
    })) {
      const file = join(h.scratch, `bandwidth-${name}`);
      writeFileSync(file, value, { mode: 0o600 });
      files[`numbers.bandwidth.${name}_FILE`] = file;
    }
    const answers = h.answersFile({
      ...NO_PHONE,
      'reach.phone': true,
      'reach.carrier': 'bandwidth',
      ...files,
      'numbers.bandwidth.number_choice': 'search_and_buy',
      'channel.phone-bandwidth.DEEPGRAM_API_KEY_FILE': join(h.scratch, 'speech.key'),
      'channel.phone-bandwidth.codec': 'PCMU@8000h',
      'phone.buy': 'first_match',
      'public_address.provider': 'cloudflared',
      'screening.greeting': 'Welcome to our studio.',
    });
    const init = await h.run(['init', '--answers', answers]);
    expect(init.err).toBe('');
    expect(init.out).toContain('phone: ready');
    expect((await h.run(['start'])).err).toBe('');
    expect(fake.orders()).toBe(1);
    const voice = fake.apps[0]?.CallInitiatedCallbackUrl ?? '';
    expect(fake.linked()).toBe(fake.apps[0]?.ApplicationId);
    expect(fake.apps[0]?.Password).toBe(PASSWORD);
    const local = h.started[0]?.publicUrl ?? '';
    const transport = loopbackTransport(local);
    const id = `c-${randomBytes(4).toString('hex')}-${randomUUID()}`;
    const events: Record<string, string> = {
      voice: 'initiate',
      action: 'redirect',
      confirm: 'transferAnswer',
      accept: 'gather',
      result: 'transferComplete',
    };
    const post = (suffix: string, password = PASSWORD, more: Record<string, unknown> = {}) => {
      const body = JSON.stringify({
        eventType: events[suffix],
        accountId: ACCOUNT.accountId,
        callId: id,
        to: number,
        from: '+14155550123',
        direction: 'inbound',
        ...more,
      });
      return transport.post({
        path: new URL(voice).pathname.replace(/voice$/, suffix),
        pathSuffix: suffix,
        query: '',
        body,
        headers: { 'content-type': 'application/json', authorization: basic(CALLBACK_USER, password) },
      });
    };
    expect((await post('voice', 'wrong')).status).toBe(403);
    // A callback of another event on this route is refused too.
    expect((await post('voice', PASSWORD, { eventType: 'gather' })).status).toBe(403);
    const answer = await post('voice');
    expect(answer.body).toContain('<SpeakSentence>Welcome to our studio.</SpeakSentence>');
    expect(answer.body).toContain('<StartStream name="cardea" mode="bidirectional"');
    expect(answer.body).toContain(`<Redirect redirectUrl="${voice.replace(/voice$/, 'action')}"`);
    expect(answer.body).toContain(`username="${CALLBACK_USER}" password="${PASSWORD}"`);
    const streamUrl = answer.body.match(/destination="(wss:[^"]+)"/)?.[1] ?? '';
    const ticket = answer.body.match(/destinationPassword="([^"]+)"/)?.[1] ?? '';
    expect(ticket).toMatch(/^[a-f\d]{48}$/);
    expect(new URL(streamUrl).search).toBe('');
    const socketUrl = local.replace(/^http/, 'ws') + new URL(streamUrl).pathname;
    h.script(
      (await fixtureDecisions('fit-forward.convo.yaml')).map((d) =>
        d.action?.type === 'forward' ? { ...d, action: { ...d.action, targetId: 'operator' } } : d,
      ),
    );
    // Without the ticket, or with another one: refused before any audio.
    for (const headers of [{}, { authorization: basic(CALLBACK_USER, 'f'.repeat(48)) }]) {
      const refused = new WebSocket(socketUrl, { headers });
      expect(await new Promise<number>((resolve) => refused.once('close', resolve))).toBe(1008);
    }
    const streamId = randomUUID();
    const socket = new WebSocket(socketUrl, { headers: { authorization: basic(CALLBACK_USER, ticket) } });
    ws = socket;
    let heard = 0;
    socket.on('message', (data) => {
      const message = JSON.parse(data.toString());
      if (message.eventType === 'playAudio') {
        expect(message.media.contentType).toBe('audio/pcmu');
        expect(Buffer.from(message.media.payload, 'base64')).toHaveLength(3);
        heard++;
      }
    });
    await waitFor(() => socket.readyState === WebSocket.OPEN);
    socket.send(
      JSON.stringify({
        eventType: 'start',
        metadata: {
          accountId: ACCOUNT.accountId,
          callId: id,
          streamId,
          streamName: 'cardea',
          tracks: [{ name: 'inbound', mediaFormat: { encoding: 'audio/PCMU', sampleRate: 8000 } }],
        },
      }),
    );
    for (let n = 0; n < 3; n++) {
      const before = heard;
      socket.send(JSON.stringify({ eventType: 'media', track: 'inbound', sequenceNumber: n + 1, payload: 'AQID' }));
      await waitFor(() => heard > before);
    }
    await waitFor(() => socket.readyState === WebSocket.CLOSED);
    expect(audio).toHaveLength(3);
    expect(audio[0]).toEqual(Buffer.from([1, 2, 3]));
    const dial = await post('action');
    expect(dial.body).toContain('<Transfer callTimeout="25"');
    expect(dial.body).toContain(`>${FORWARD_NUMBER}</PhoneNumber>`);
    expect(dial.body).toContain('/confirm');
    expect(dial.body).toContain('/result');
    // The operator's leg answered: Bandwidth asks for its document at transferAnswerUrl.
    const legId = `c-${randomBytes(4).toString('hex')}-${randomUUID()}`;
    const leg = { callId: legId, to: FORWARD_NUMBER, ...(parent ? { parentCallId: id } : {}) };
    const prompt = await post('confirm', PASSWORD, leg);
    expect(prompt.body).toContain('<Gather gatherUrl=');
    expect(prompt.body).toContain(
      'A call from Riley Sample with Example Publishing about book design project next month; press 1 to take it.',
    );
    expect((await post('confirm', PASSWORD, leg)).body).toContain('<Hangup');
    const otherLeg = { ...leg, callId: `c-${randomBytes(4).toString('hex')}-${randomUUID()}`, digits: '1' };
    expect((await post('accept', PASSWORD, otherLeg)).body).toContain('<Hangup');
    const accepted = await post('accept', PASSWORD, { ...leg, digits: digit });
    if (digit === '2') {
      expect(accepted.body).toContain('<Hangup');
      const fallback = await post('result', PASSWORD, { cause: 'hangup' });
      expect(fallback.body).toContain('<StartStream');
      expect(fallback.body).not.toContain(ticket);
    } else {
      expect(accepted.body).not.toContain('<Hangup');
      expect((await post('result', PASSWORD, { cause: 'hangup' })).body).toContain('<Hangup');
    }
    transport.close();
  } finally {
    ws?.terminate();
    await h.close();
  }
});

numbersConformance(
  {
    id: 'numbers.bandwidth (fake HTTP)',
    async create() {
      bandwidth();
      return bandwidthNumbers(ACCOUNT);
    },
  },
  vitest,
);
