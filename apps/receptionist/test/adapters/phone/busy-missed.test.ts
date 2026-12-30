// PANT-3654: a new call answered busy never reaches a conversation, so the channel hands it to `missed` to be
// kept as a missed call: the call id, the caller's contact id and the two numbers. A call already under way
// that gets a busy answer again is no new missed call. Fictional numbers only.
import { createHmac, randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { plivoChannel, settingsSchema } from '../../../src/adapters/channel/phone-plivo/adapter.js';
import { createCarrierSpeechRuntime } from '../../../src/adapters/voice-runtime/carrier-speech/runtime.js';
import type { PhoneEnds } from '../../../src/contracts/caller-number.js';
import type { ConversationHost } from '../../../src/contracts/index.js';
import { eventually, TEST_PUBLIC_URL } from '../../support/fake-carrier.js';
import { CARRIER_TOKEN } from '../../support/fake-providers.js';
import { fakeClock } from '../../support/scripted-conversation.js';
import { createStubHost } from '../../support/stub-host.js';
import { phoneRig } from './helpers.js';

const OWN = '+14155550103';
const CALLER = '+14155550123';

type Missed = { callId: string; contactId: string; ends?: PhoneEnds };

describe('a busy answer is a missed call (PANT-3654)', () => {
  it('Twilio: the call over the cap is handed on as missed, with the numbers to store', async () => {
    const missed: Missed[] = [];
    const { carrier, stop } = phoneRig({
      host: createStubHost({ replies: [] }),
      settings: { maxConcurrentCalls: 1 },
      missed: async (call) => {
        missed.push(call);
      },
    });
    expect((await carrier.call()).busy).toBe(false);
    const refused = await carrier.call({ from: CALLER, to: OWN });
    expect(refused.busy).toBe(true);
    await eventually(() => missed.length === 1);
    expect(missed).toEqual([
      {
        callId: refused.callSid,
        contactId: expect.stringMatching(/^ct_/),
        ends: { from: CALLER, to: OWN },
      },
    ]);
    await stop();
  });

  it('Plivo: a call refused busy is handed on as missed, with the numbers to store', async () => {
    const { clock, timers } = fakeClock();
    const missed: Missed[] = [];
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
        // A Plivo line cannot say the recording notice yet: a recorded call is refused busy.
        recordingAnnouncement: async () => ({ announcement: 'This call is recorded.' }),
        resolveLine: async () => undefined,
        missed: async (call: Missed) => {
          missed.push(call);
        },
        host: { begin: vi.fn() } as unknown as ConversationHost,
      } as Parameters<typeof plivoChannel>[2],
      { listen: vi.fn(), speak: vi.fn() },
      async () => CARRIER_TOKEN,
    );
    const id = randomUUID();
    const path = '/hooks/abc/voice';
    const params = new URLSearchParams({ CallUUID: id, From: CALLER.slice(1), To: OWN.slice(1) });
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
    expect(String(response?.body)).toContain('reason="busy"');
    await eventually(() => missed.length === 1);
    expect(missed).toEqual([{ callId: id, contactId: expect.stringMatching(/^ct_/), ends: { from: CALLER, to: OWN } }]);
  });
});
