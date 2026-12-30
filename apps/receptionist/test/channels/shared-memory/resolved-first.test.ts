import { describe, expect, it } from 'vitest';
import { createPhoneTwilioChannel } from '../../../src/adapters/channel/phone-twilio/adapter.js';
import { VERIFIED_ATTESTATION } from '../../../src/adapters/channel/phone-twilio/handlers.js';
import { PhoneTwilioSettingsSchema } from '../../../src/adapters/channel/phone-twilio/settings.js';
import { createCarrierSpeechRuntime } from '../../../src/adapters/voice-runtime/carrier-speech/runtime.js';
import { runTextChannel } from '../../../src/channels/text/index.js';
import { scriptedTextChannel } from '../../../src/channels/text/scripted.js';
import { type ConversationHost, deriveContactId } from '../../../src/contracts/index.js';
import { phoneWiring } from '../../../src/phone/wiring.js';
import { baseConfig } from '../../screening/fixtures.js';
import { eventually, FakeCarrier, TEST_AUTH_TOKEN, TEST_PUBLIC_URL } from '../../support/fake-carrier.js';
import { FAKE_CALLER } from '../../support/fake-relay.js';
import { openGate } from '../../support/permits.js';
import { fakeClock } from '../../support/scripted-conversation.js';
import { createStubHost } from '../../support/stub-host.js';
import { fakeTime, settled } from '../../support/takeover-rig.js';

const SALT = 'resolved-first-salt';
const RESOLVED_TEXT_ID = 'ct_aaaaaaaaaaaaaaaaaaaaaaaa';
const RESOLVED_PHONE_ID = 'ct_bbbbbbbbbbbbbbbbbbbbbbbb';

describe('every channel resolves the contact before begin (C4.79)', () => {
  it('every channel resolves the contact before begin', async () => {
    // 1. Text runner path.
    const textEvents: string[] = [];
    const textResolvedInputs: string[] = [];
    const textStub = createStubHost({ replies: ['Noted.'] });
    const textHost: ConversationHost = {
      async begin(init) {
        textEvents.push(`begin:${init.contact.contactId}`);
        return textStub.begin(init);
      },
    };

    const time = fakeTime();
    const { parts, platform } = scriptedTextChannel({ assurance: 'carrier_attested' });
    const textChannel = runTextChannel(parts, {
      salt: SALT,
      audience: () => 'guests',
      clock: time.clock,
      timers: time.timers,
      gate: openGate,
      async resolveContact(aliasId) {
        textEvents.push(`resolve:${aliasId}`);
        textResolvedInputs.push(aliasId);
        return RESOLVED_TEXT_ID;
      },
    });
    const textAbort = new AbortController();
    const textRun = textChannel.run(textHost, textAbort.signal);
    await settled();

    try {
      await platform.post({ thread: 'dm-order', from: 'T0EXAMPLE:U0ORDER', text: 'Hello.' });
      await textChannel.settled();
      await settled();
      await textChannel.settled();

      const expectedAlias = deriveContactId(SALT, 'scripted', 'T0EXAMPLE:U0ORDER');
      expect(textResolvedInputs).toEqual([expectedAlias]);
      expect(textEvents).toEqual([`resolve:${expectedAlias}`, `begin:${RESOLVED_TEXT_ID}`]);
      expect(textStub.sessions).toHaveLength(1);
      expect(textStub.sessions[0]?.init.contact.contactId).toBe(RESOLVED_TEXT_ID);
    } finally {
      textAbort.abort();
      await textRun;
      await textChannel.dispose();
    }

    // 2. Phone channel path.
    const phoneEvents: string[] = [];
    const phoneResolvedInputs: string[] = [];
    const phoneStub = createStubHost({ replies: ['Hello.'] });
    const phoneHost: ConversationHost = {
      async begin(init) {
        phoneEvents.push(`begin:${init.contact.contactId}`);
        return phoneStub.begin(init);
      },
    };

    const phoneTime = fakeClock();
    const runtime = createCarrierSpeechRuntime({ clock: phoneTime.clock, timers: phoneTime.timers });
    const config = baseConfig();
    const phoneChannel = createPhoneTwilioChannel({
      settings: PhoneTwilioSettingsSchema.parse({ maxConcurrentCalls: 5 }),
      authToken: async () => TEST_AUTH_TOKEN,
      async resolveContact(contactId) {
        phoneEvents.push(`resolve:${contactId}`);
        phoneResolvedInputs.push(contactId);
        return RESOLVED_PHONE_ID;
      },
      ...phoneWiring({
        settings: {
          publicBaseUrl: async () => TEST_PUBLIC_URL,
          contactSalt: async () => SALT,
          screening: async () => config,
        },
        runtime,
        clock: phoneTime.clock,
        timers: phoneTime.timers,
        log: { warn() {} },
      }),
    });
    const phoneAbort = new AbortController();
    const phoneRunning = phoneChannel.run(phoneHost, phoneAbort.signal);
    const carrier = new FakeCarrier({ handlers: phoneChannel.routeHandlers });

    try {
      const call = await carrier.call({ stirVerstat: VERIFIED_ATTESTATION });
      await call.connect();
      await eventually(() => phoneStub.sessions.length === 1);

      const expectedPhone = deriveContactId(SALT, 'phone', FAKE_CALLER);
      expect(phoneResolvedInputs).toEqual([expectedPhone]);
      expect(phoneEvents).toEqual([`resolve:${expectedPhone}`, `begin:${RESOLVED_PHONE_ID}`]);
      expect(phoneStub.sessions).toHaveLength(1);
      expect(phoneStub.sessions[0]?.init.contact.contactId).toBe(RESOLVED_PHONE_ID);
    } finally {
      await phoneChannel.stop();
      phoneAbort.abort();
      await phoneRunning;
    }
  });
});
