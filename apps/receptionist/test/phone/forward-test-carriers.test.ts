// S11.12 on both carriers (s11-one-phone): Cardea places no call to test a forward (J3.50); the
// operator calls the old line, and the channel tells the forwarded call apart from any other. The
// Twilio channel is covered in existing-numbers.test.ts; this is the Plivo channel. No network.
import { createHmac, randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { plivoChannel, settingsSchema } from '../../src/adapters/channel/phone-plivo/adapter.js';
import { FORWARD_TEST_LINE } from '../../src/adapters/channel/phone-twilio/handlers.js';
import { createCarrierSpeechRuntime } from '../../src/adapters/voice-runtime/carrier-speech/runtime.js';
import { TEST_PUBLIC_URL } from '../support/fake-carrier.js';
import { CARRIER_TOKEN } from '../support/fake-providers.js';
import { fakeClock } from '../support/scripted-conversation.js';

// Fictional numbers only.
const OWN = '+14155550103';
const OLD_LINE = '+12025550142';
const OPERATOR_PHONE = '+14155550122';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('forwarding test call (S11.12, Plivo channel)', () => {
  it("answers the operator's forwarded test call and screens every other call", async () => {
    const { clock, timers } = fakeClock();
    let waiting = true;
    const seen: { from: string | undefined; forwardedFrom?: string | undefined }[] = [];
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
        // The store's rule, reduced: the open test's phone, forwarded by the old line when the carrier says.
        forwardTestArrived: async (call) => {
          seen.push(call);
          const test =
            waiting &&
            call.from === OPERATOR_PHONE &&
            (call.forwardedFrom === undefined || call.forwardedFrom === OLD_LINE);
          if (test) waiting = false;
          return test;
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
    const voice = async (from: string, forwardedFrom?: string) => {
      const path = '/hooks/abc/voice';
      const params = new URLSearchParams({
        CallUUID: randomUUID(),
        From: from.slice(1),
        To: OWN.slice(1),
        ...(forwardedFrom === undefined ? {} : { ForwardedFrom: forwardedFrom.slice(1) }),
      });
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
      // Another caller is screened, even while a test is open.
      expect(await voice('+14155550123')).toContain('<Speak>Welcome to our studio.</Speak>');
      // The operator's phone, forwarded by another line, is not this test.
      expect(await voice(OPERATOR_PHONE, '+12025550199')).toContain('<Speak>Welcome to our studio.</Speak>');
      // Forwarded by the old line: the test call, answered and ended without screening.
      expect(await voice(OPERATOR_PHONE, OLD_LINE)).toBe(
        `<Response><Speak>${FORWARD_TEST_LINE}</Speak><Hangup/></Response>`,
      );
      // With no test open, the same phone is an ordinary caller.
      expect(await voice(OPERATOR_PHONE)).toContain('<Speak>Welcome to our studio.</Speak>');
      expect(seen.map((call) => call.forwardedFrom)).toEqual([undefined, '+12025550199', OLD_LINE, undefined]);
    } finally {
      await channel.dispose();
    }
  });
});
