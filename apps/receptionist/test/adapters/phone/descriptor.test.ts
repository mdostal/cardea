// S1.102: the descriptor is complete and strict, its route templates are exactly the handlers the
// instance serves, its doctor is offline, and `dispose()` resolves only after a live call has ended.
import { createDoctorContext, createRegistry, createScope, isAdapterId, Secret } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { PHONE_TWILIO_ID, type PhoneTwilioChannel } from '../../../src/adapters/channel/phone-twilio/adapter.js';
import {
  PHONE_TWILIO_ROUTES,
  PHONE_TWILIO_SECRET,
  phoneTwilioDescriptor,
} from '../../../src/adapters/channel/phone-twilio/descriptor.js';
import { ADAPTERS } from '../../../src/adapters/index.js';
import { createCarrierSpeechRuntime } from '../../../src/adapters/voice-runtime/carrier-speech/runtime.js';
import { CAPABILITY_IDS } from '../../../src/capabilities.js';
import { phoneWiring } from '../../../src/phone/wiring.js';
import { baseConfig } from '../../screening/fixtures.js';
import { FakeCarrier, TEST_AUTH_TOKEN, TEST_PUBLIC_URL } from '../../support/fake-carrier.js';
import { settle } from '../../support/fake-relay.js';
import { fakeClock } from '../../support/scripted-conversation.js';
import { createStubHost } from '../../support/stub-host.js';
import { phoneRig } from './helpers.js';

function scopeWith(secrets: Record<string, string>) {
  return createScope({
    id: 'front-desk',
    displayName: 'Front desk',
    dir: '/nonexistent',
    secrets: {
      get: async (name) => (name in secrets ? Secret.of(secrets[name] as string) : undefined),
      set: async () => {},
      delete: async () => {},
    },
  });
}

describe('channel.phone-twilio descriptor (S1.102)', () => {
  it('descriptor and drain', async () => {
    const descriptor = phoneTwilioDescriptor();
    const registry = createRegistry({ capabilities: ['channel'], adapters: [descriptor] });
    expect(registry.get(PHONE_TWILIO_ID)).toBe(descriptor);
    expect(descriptor).toMatchObject({ id: PHONE_TWILIO_ID, capability: 'channel', descriptorVersion: 1 });
    expect(PHONE_TWILIO_ID).toBe('channel.phone-twilio');

    // Settings are strict, with defaults.
    const schema = descriptor.settingsSchema;
    expect(schema.parse({})).toEqual({ maxConcurrentCalls: 3, whisperAccept: true });
    expect(schema.safeParse({ numberE164: '+13125550100', maxConcurrentCalls: 5, whisperAccept: false }).success).toBe(
      true,
    );
    expect(schema.safeParse({ forwardTo: '+13125550123' }).success).toBe(false);
    expect(schema.safeParse({ authToken: 'x' }).success).toBe(false);
    expect(schema.safeParse({ numberE164: '3125550100' }).success).toBe(false);
    expect(schema.safeParse({ maxConcurrentCalls: 0 }).success).toBe(false);
    expect(schema.safeParse({ maxConcurrentCalls: 21 }).success).toBe(false);
    expect(schema.safeParse({ whisperAccept: 'yes' }).success).toBe(false);

    // One secret of its own, this receptionist's only.
    expect(descriptor.secrets.map((s) => [s.name, s.required, s.receptionistOnly])).toEqual([
      [PHONE_TWILIO_SECRET, true, true],
    ]);

    // The wizard step says how a call flows, and names no account, key page or prerequisite.
    const [step] = descriptor.wizardSteps;
    expect(descriptor.wizardSteps).toHaveLength(1);
    expect(step?.help).toMatch(/press 1/);
    expect(step?.help).toMatch(/takes a message/);
    expect(step?.fields.map((f) => f.name)).toEqual(['whisperAccept', 'maxConcurrentCalls', 'same_account_as_number']);
    expect(step?.fields.some((f) => f.kind === 'secret')).toBe(false);
    expect(step?.check?.({ maxConcurrentCalls: '0' })).toMatch(/1 to 20/);
    expect(step?.check?.({ maxConcurrentCalls: '4' })).toBeUndefined();
    expect(step?.check?.({})).toBeUndefined();

    // The doctor reads only whether the secret is set.
    const ctx = (set: string[]) =>
      createDoctorContext({
        scopeId: 'front-desk',
        displayName: 'Front desk',
        dir: '/nonexistent',
        hasSecret: async (name) => set.includes(name),
        env: () => undefined,
      });
    expect(await descriptor.doctor(ctx([]))).toEqual([
      expect.objectContaining({ level: 'fail', fix: expect.stringContaining('wizard') }),
    ]);
    expect((await descriptor.doctor(ctx([PHONE_TWILIO_SECRET])))[0]?.level).toBe('ok');

    // Unwired (the static list): it describes itself and refuses to create, naming why.
    await expect(descriptor.create(scopeWith({}), {})).rejects.toThrow(/cardea start/);
    await expect(descriptor.create(scopeWith({}), { extra: 1 })).rejects.toThrow();

    // Wired, the instance serves exactly the declared templates.
    const time = fakeClock();
    const config = baseConfig();
    const wired = phoneTwilioDescriptor(() =>
      phoneWiring({
        settings: {
          publicBaseUrl: async () => TEST_PUBLIC_URL,
          contactSalt: async () => 'descriptor-test-salt',
          screening: async () => config,
        },
        runtime: createCarrierSpeechRuntime({ clock: time.clock, timers: time.timers }),
        clock: time.clock,
        timers: time.timers,
      }),
    );
    const instance = (await wired.create(
      scopeWith({ [PHONE_TWILIO_SECRET]: TEST_AUTH_TOKEN }),
      {},
    )) as PhoneTwilioChannel;
    expect(instance.traits).toEqual({ kind: 'live', features: ['audio', 'dtmf', 'can_join_meeting'] });
    const declared = (kind: 'http' | 'ws') =>
      PHONE_TWILIO_ROUTES.filter((route) => route.kind === kind)
        .map((route) => route.pathSuffix)
        .sort();
    expect(Object.keys(instance.routeHandlers.http ?? {}).sort()).toEqual(declared('http'));
    expect(Object.keys(instance.routeHandlers.ws ?? {}).sort()).toEqual(declared('ws'));
    expect(declared('http')).toEqual([
      'action',
      'companion',
      'dial-result',
      'meeting-status',
      'meeting-voice',
      'voice',
      'whisper',
    ]);
    expect(declared('ws')).toEqual(['relay']);
    // Every webhook is a signed form post, so each is read as raw bytes.
    for (const route of PHONE_TWILIO_ROUTES) {
      expect(route.method).toBe(route.kind === 'ws' ? 'GET' : 'POST');
      expect(route.rawBody).toBe(route.kind === 'http' ? true : undefined);
    }

    // The secret is read through the scope: a signed call is taken, and without the secret it is refused.
    const host = createStubHost({ replies: ['Hello.'] });
    const abort = new AbortController();
    const running = instance.run(host, abort.signal);
    await expect(instance.run(host, abort.signal)).rejects.toThrow(/already running/);
    const carrier = new FakeCarrier({ handlers: instance.routeHandlers });
    expect((await carrier.call()).answer.status).toBe(200);
    const unset = (await wired.create(scopeWith({}), {})) as PhoneTwilioChannel;
    void unset.run(host, abort.signal);
    expect((await new FakeCarrier({ handlers: unset.routeHandlers }).call()).answer.status).toBe(403);
    await instance.stop();
    abort.abort();
    await running;

    // The static list holds it, unwired, under the real capability ids (s1-wizard-e2e); the
    // composition root wires it to each receptionist's stored settings.
    const build = createRegistry({ capabilities: CAPABILITY_IDS, adapters: ADAPTERS });
    expect(build.get(PHONE_TWILIO_ID)?.routes).toEqual(PHONE_TWILIO_ROUTES);
    expect(ADAPTERS.some((adapter) => adapter.id === PHONE_TWILIO_ID)).toBe(true);
    await expect(build.get(PHONE_TWILIO_ID)?.create(scopeWith({}), {})).rejects.toThrow(/cardea start/);
    // Its id fits the grammar scoped secrets and scope directories use.
    expect(isAdapterId(PHONE_TWILIO_ID)).toBe(true);
  });

  it('dispose resolves only after the call ends, and takes no new call meanwhile', async () => {
    const host = createStubHost({ replies: ['One moment.', 'Go on.'] });
    const { channel, carrier } = phoneRig({ host });
    const call = await carrier.call();
    await call.connect();
    await call.say('Hello.');

    let disposed = false;
    const disposing = channel.dispose().then(() => {
      disposed = true;
    });
    await settle(10);
    expect(disposed).toBe(false);

    // The live call carries on; a new caller hears busy and a new relay is turned away.
    await call.say('Are you still there?');
    expect(call.relay?.spoken()).toEqual(['One moment.', 'Go on.']);
    expect((await carrier.call()).busy).toBe(true);
    expect(disposed).toBe(false);

    await call.hangUp();
    await disposing;
    expect(disposed).toBe(true);
    expect(channel.activeCalls()).toBe(0);
    expect(host.sessions[0]?.finished).toEqual([{ by: 'caller_hung_up' }]);
  });

  it('warm transfer is unsupported', async () => {
    const { channel } = phoneRig({ host: createStubHost({ replies: [] }) });
    await expect(
      channel.forward('any', { id: 'studio-desk', label: 'Studio desk', e164: '+442079460123' }, 'warm'),
    ).rejects.toThrow(/unsupported/);
  });
});
