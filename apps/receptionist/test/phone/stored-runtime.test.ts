import { createScope } from '@cardea/conversation';
import { expect, it } from 'vitest';
import { STACK_CONFLICTS } from '../../src/adapters/stack.js';
import { takesMedia } from '../../src/adapters/voice-runtime/gemini-live/runtime.js';
import { livekitRuntimeDescriptor } from '../../src/adapters/voice-runtime/livekit/descriptor.js';
import { PhoneRooms } from '../../src/adapters/voice-runtime/livekit/phone.js';
import { phoneSpeechAdapters, speechRoleOf, storedPhoneRuntime } from '../../src/phone/stored.js';
import type { Slug } from '../../src/store/slug.js';

it('accepts stored LiveKit on Plivo only and gives the Twilio repair command', async () => {
  const slug = 'front-desk' as Slug;
  const descriptor = livekitRuntimeDescriptor({ phoneFor: () => new PhoneRooms(slug) });
  const instance = await descriptor.create(
    createScope({
      id: slug,
      displayName: 'Desk',
      dir: '/nonexistent',
      secrets: { get: async () => undefined, set: async () => {}, delete: async () => {} },
    }),
    {},
  );
  const runtime = {
    choose: async () => null,
    resolver: {
      get: async () => ({ ok: true as const, adapterId: descriptor.id, instance }),
      release: async () => {},
      dispose: async () => {},
    },
  };
  const plivo = await storedPhoneRuntime(runtime, slug, 'channel.phone-plivo');
  expect(plivo.raw).toBe(true);
  expect(takesMedia(plivo.speechRuntime)).toBe(true);
  expect(await phoneSpeechAdapters({ slug, runtime }, 'channel.phone-plivo', plivo.speechRuntime.runtimeId)).toEqual({
    stt: descriptor.id,
    tts: descriptor.id,
  });
  await expect(storedPhoneRuntime(runtime, slug, 'channel.phone-twilio')).rejects.toThrow(
    'cardea settings adapter front-desk voice_runtime voice_runtime.carrier_speech',
  );
  expect(STACK_CONFLICTS.find((c) => c.adapter === descriptor.id)?.with).toEqual(['channel.phone-twilio']);
  await plivo.speechRuntime.dispose();
});

it('hears and speaks a number handed on with what its first receptionist was given, unless the new one has its own', async () => {
  const choice = (id: string) => ({ adapterId: id, settings: {}, settingsVersion: 1 });
  const chosen: Record<string, Record<string, string>> = {
    'front-desk': { stt: 'stt.google', tts: 'tts.google' },
    screener: {},
    sales: { stt: 'stt.deepgram' },
  };
  const runtime = {
    choose: async (slug: string, capability: string) => {
      const id = chosen[slug]?.[capability];
      return id === undefined ? null : choice(id);
    },
  } as unknown as Parameters<typeof speechRoleOf>[0];
  expect(await speechRoleOf(runtime, 'screener', 'front-desk', 'stt')).toBe('front-desk');
  expect(await speechRoleOf(runtime, 'screener', 'front-desk', 'tts')).toBe('front-desk');
  expect(await speechRoleOf(runtime, 'sales', 'front-desk', 'stt')).toBe('sales');
  expect(await speechRoleOf(runtime, 'front-desk', 'front-desk', 'stt')).toBe('front-desk');
  // Nobody chose a listener: the channel's own is left to it, as before.
  expect(await speechRoleOf(runtime, 'screener', 'screener', 'stt')).toBe('screener');
  expect(await speechRoleOf(runtime, 'screener', undefined, 'stt')).toBe('screener');
});
