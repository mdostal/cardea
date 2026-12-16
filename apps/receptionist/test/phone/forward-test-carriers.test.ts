// S11.12 on both carriers (s11-one-phone): Plivo and Twilio each place the forwarding test call, and
// the Plivo channel answers a test call that came back from the receptionist's own number without
// screening it. No network: Plivo's API is a stubbed fetch, Twilio's the fake HTTP client.
import { createHmac, randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { plivoChannel, settingsSchema } from '../../src/adapters/channel/phone-plivo/adapter.js';
import { FORWARD_TEST_LINE } from '../../src/adapters/channel/phone-twilio/handlers.js';
import { plivoNumbers } from '../../src/adapters/numbers/plivo/adapter.js';
import { TEST_CALL_TWIML } from '../../src/adapters/numbers/twilio/client.js';
import { createCarrierSpeechRuntime } from '../../src/adapters/voice-runtime/carrier-speech/runtime.js';
import { twilioOverFake } from '../adapters/numbers/helpers.js';
import { TEST_PUBLIC_URL } from '../support/fake-carrier.js';
import { CARRIER_TOKEN } from '../support/fake-providers.js';
import { fakeClock } from '../support/scripted-conversation.js';

// Fictional numbers only.
const OWN = '+14155550103';
const OLD_LINE = '+12025550142';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('forwarding test call (S11.12, both carriers)', () => {
  it('Plivo places a short call from the own number whose answered leg fetches the test route', async () => {
    const sent: { url: string; body: Record<string, string> }[] = [];
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      sent.push({ url, body: JSON.parse(String(init.body ?? '{}')) });
      return Response.json({ request_uuid: randomUUID() });
    });
    const answerUrl = 'https://cardea.example.com/hooks/abc/test';
    await plivoNumbers('account', 'token').placeTestCall?.(OWN, OLD_LINE, answerUrl);
    expect(sent).toHaveLength(1);
    expect(new URL(sent[0]?.url ?? '').pathname).toBe('/v1/Account/account/Call/');
    expect(sent[0]?.body).toMatchObject({
      from: OWN.slice(1),
      to: OLD_LINE.slice(1),
      answer_url: answerUrl,
      answer_method: 'POST',
      time_limit: '30',
    });
    await expect(
      plivoNumbers('account', 'token').placeTestCall?.(OWN, OLD_LINE, 'http://cardea.example.com/test'),
    ).rejects.toMatchObject({ kind: 'invalid' });
    expect(sent).toHaveLength(1);
  });

  it('Twilio places a short call from the own number with inline TwiML that only waits and hangs up', async () => {
    const { http, numbers } = twilioOverFake();
    await numbers.placeTestCall?.(OWN, OLD_LINE, 'https://cardea.example.com/hooks/abc/test');
    const [created] = http.calls('call.create');
    expect(created?.data).toMatchObject({ From: OWN, To: OLD_LINE, Twiml: TEST_CALL_TWIML, TimeLimit: 30 });
    expect(created?.data.Url).toBeUndefined();
    await expect(numbers.placeTestCall?.('not a number', OLD_LINE, '')).rejects.toMatchObject({ kind: 'invalid' });
    expect(http.calls('call.create')).toHaveLength(1);
  });

  it('the Plivo channel answers the returning test call and screens it only when no test is waiting', async () => {
    const { clock, timers } = fakeClock();
    let waiting = true;
    const arrivals: boolean[] = [];
    const channel = plivoChannel(
      'studio',
      settingsSchema.parse({ numberE164: OWN }),
      {
        clock,
        timers,
        runtime: createCarrierSpeechRuntime({ clock, timers }),
        publicBaseUrl: async () => TEST_PUBLIC_URL,
        contactSalt: async () => 'studio',
        forwardTargets: { resolve: async () => undefined },
        openingLine: async () => 'Welcome to our studio.',
        resolveLine: async () => undefined,
        forwardTestArrived: async () => {
          arrivals.push(waiting);
          const was = waiting;
          waiting = false;
          return was;
        },
        host: {
          async begin() {
            throw new Error('Unexpected session');
          },
        },
      },
      { listen: vi.fn(), speak: vi.fn() },
      async () => CARRIER_TOKEN,
    );
    const voice = async (from: string) => {
      const path = '/hooks/abc/voice';
      const params = new URLSearchParams({ CallUUID: randomUUID(), From: from.slice(1), To: OWN.slice(1) });
      params.sort();
      const signature = createHmac('sha256', CARRIER_TOKEN)
        .update(`${TEST_PUBLIC_URL + path}?${[...params].flat().join('')}.nonce`)
        .digest('base64');
      const response = await channel.routeHandlers.http?.voice?.({
        routeId: 'abc',
        method: 'POST',
        path,
        pathSuffix: 'voice',
        query: '',
        headers: { 'x-plivo-signature-v3': signature, 'x-plivo-signature-v3-nonce': 'nonce' },
        rawBody: Buffer.from(params.toString()),
      });
      return response?.body;
    };
    try {
      // Another caller never touches the test, even while one is waiting.
      expect(await voice('+14155550123')).toContain('<Speak>Welcome to our studio.</Speak>');
      expect(arrivals).toEqual([]);
      expect(await voice(OWN)).toBe(`<Response><Speak>${FORWARD_TEST_LINE}</Speak><Hangup/></Response>`);
      // With no test waiting, a call from the own number is an ordinary call.
      expect(await voice(OWN)).toContain('<Speak>Welcome to our studio.</Speak>');
      expect(arrivals).toEqual([true, false]);
    } finally {
      await channel.dispose();
    }
  });
});
