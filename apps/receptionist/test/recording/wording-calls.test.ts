// PANT-4294: on every phone path a recorded call opens in the chosen wording, the record keeps the words that were
// said, and a call that was told nothing is not recorded. Fake carriers, invented numbers.
import { createHmac, randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { plivoChannel, settingsSchema } from '../../src/adapters/channel/phone-plivo/adapter.js';
import { createCarrierSpeechRuntime } from '../../src/adapters/voice-runtime/carrier-speech/runtime.js';
import type { ConversationHost } from '../../src/contracts/index.js';
import { STOP_ACKNOWLEDGEMENT } from '../../src/recording/host.js';
import { announcedGreeting, createOperatorRecordingStart } from '../../src/recording/index.js';
import {
  announceRecording,
  RECORDING_ANNOUNCEMENT,
  SHORT_ANNOUNCEMENT,
  standaloneAnnouncement,
} from '../../src/recording/wording.js';
import { TEST_PUBLIC_URL } from '../support/fake-carrier.js';
import { CARRIER_TOKEN } from '../support/fake-providers.js';
import { fakeClock } from '../support/scripted-conversation.js';
import { fakeRecorder, recordingHome, recordingPhoneRig, STUDIO, wireRecording } from './support.js';

const PERSON = { actor: 'operator', via: 'cli', confirmedVia: 'prompt' } as const;
const GREETING = 'Hi, this is Robin at Example Studio. How can I help?';
const SHORT = 'Hi, this is Robin at Example Studio, on a recorded line. How can I help?';

async function recorded(wording?: string) {
  const home = await recordingHome();
  await home.setAudio('true');
  const choose = async (value: string) => {
    const set = await home.h.service.setSetting(home.h.home, { slug: STUDIO, key: 'recording.wording', value }, PERSON);
    expect(set.ok).toBe(true);
  };
  if (wording !== undefined) await choose(wording);
  const carrier = fakeRecorder();
  return { home, choose, carrier, wired: wireRecording(home, 'phone', carrier.recorder) };
}

describe('a Twilio call', () => {
  it('hears the wording that is stored now, whole, in one greeting', async () => {
    const own = 'You should know that this call is recorded.';
    const { choose, wired } = await recorded();
    const rig = recordingPhoneRig(wired);
    for (const wording of ['long', 'short', own]) {
      await choose(wording);
      const call = await rig.carrier.call();
      expect(call.relayNode?.attrs.welcomeGreeting).toBe(announcedGreeting('audio', rig.config.greeting, wording));
      expect(call.relayNode?.attrs.welcomeGreetingInterruptible).toBe('none');
      await call.hangUp();
    }
  });
});

describe('a Plivo call and its look-alikes', () => {
  async function answer(more: { greets?: boolean; cannotRecord?: boolean }) {
    const { clock, timers } = fakeClock();
    const missed = vi.fn(async () => {});
    const announced = vi.fn();
    const channel = plivoChannel(
      'studio',
      settingsSchema.parse({ numberE164: '+14155550103' }),
      {
        clock,
        timers,
        runtime: createCarrierSpeechRuntime({ clock, timers }),
        publicBaseUrl: async () => TEST_PUBLIC_URL,
        contactSalt: async () => 'studio',
        forwardTargets: { resolve: async () => undefined },
        openingLine: async () => GREETING,
        recordingAnnouncement: async (_ref: string, greeting: string | undefined) =>
          announceRecording('short', greeting),
        ...(more.cannotRecord ? {} : { recordingAnnounced: announced }),
        resolveLine: async () => undefined,
        missed,
        host: { begin: vi.fn() } as unknown as ConversationHost,
      } as unknown as Parameters<typeof plivoChannel>[2],
      { listen: vi.fn(), speak: vi.fn(), ...(more.greets ? { greets: true } : {}) } as Parameters<
        typeof plivoChannel
      >[3],
      async () => CARRIER_TOKEN,
    );
    const path = '/hooks/abc/voice';
    const params = new URLSearchParams({ CallUUID: randomUUID(), From: '14155550123', To: '14155550103' });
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
    return { body: String(response?.body), announced };
  }

  it('the carrier says the greeting with the statement in it', async () => {
    const { body, announced } = await answer({});
    expect(body).toContain(`<Speak>${SHORT}</Speak><Stream`);
    // The recording waits for the stream, which opens once the words are over.
    expect(announced).not.toHaveBeenCalled();
  });

  it('a voice that greets leaves the words to the stream', async () => {
    const { body } = await answer({ greets: true });
    expect(body).not.toContain('<Speak>');
    expect(body).toContain('<Stream');
  });

  it('a line that cannot record turns the call away, in every wording', async () => {
    expect((await answer({ cannotRecord: true })).body).toContain('reason="busy"');
  });
});

describe('what the record says was announced', () => {
  it('is what was said, though the wording changes before the conversation begins', async () => {
    const { choose, wired } = await recorded('short');
    const call = { channelSessionRef: 'carrier-call-a', greeting: GREETING };
    expect(await wired.recording.announcement(call)).toEqual({
      announcement: 'Hi, this is Robin at Example Studio, on a recorded line.',
      greeting: 'How can I help?',
    });
    await choose('long');
    const session = await wired.recording.begin({ sessionId: 'call-a', channelSessionRef: 'carrier-call-a' });
    expect(session.openingLine(GREETING)).toBe(SHORT);
    expect(wired.sessions.facts('call-a')?.turns.map((turn) => turn.text)).toEqual([SHORT]);
    // The next call hears the new one.
    const next = await wired.recording.begin({ sessionId: 'call-b', channelSessionRef: 'carrier-call-b' });
    expect(next.openingLine(GREETING)).toBe(`${RECORDING_ANNOUNCEMENT} ${GREETING}`);
  });

  it('a call answered with no announcement is not recorded, though recording is switched on meanwhile', async () => {
    const { home, carrier, wired } = await recorded('short');
    await home.setAudio('false');
    expect(await wired.recording.announcement({ channelSessionRef: 'carrier-call-a', greeting: GREETING })).toBe(
      undefined,
    );
    await home.setAudio('true');
    const session = await wired.recording.begin({ sessionId: 'call-a', channelSessionRef: 'carrier-call-a' });
    expect(session.mode).toBe('transcript_only');
    expect(session.openingLine(GREETING)).toBe(GREETING);
    expect(carrier.started).toEqual([]);
  });

  it('"stop recording" works though the short wording does not name it', async () => {
    const { wired } = await recorded('short');
    const session = await wired.recording.begin({ sessionId: 'call-a', channelSessionRef: 'carrier-call-a' });
    expect(session.openingLine(GREETING)).not.toContain('stop recording');
    await wired.sessions.startAudio('call-a', wired.recording.audioStarter('call-a') as never);
    const handler = session.handler(async function* () {
      yield { type: 'reply', reply: { sessionId: 'call-a', parts: [{ type: 'text', text: 'Go on.' }] } };
    } as Parameters<typeof session.handler>[0]);
    const heard: string[] = [];
    const turn = { sessionId: 'call-a', parts: [{ type: 'text', text: 'Please stop recording.' }] };
    for await (const event of handler(turn as never, new AbortController().signal)) heard.push(JSON.stringify(event));
    expect(heard.join('')).toContain(STOP_ACKNOWLEDGEMENT);
    expect(wired.callerStops).toEqual(['call-a']);
    expect(wired.changes).toMatchObject([{ to: 'stopped', reason: 'caller_request' }]);
  });
});

describe('a recording that starts later', () => {
  it.each([
    ['short', SHORT_ANNOUNCEMENT],
    ['long', RECORDING_ANNOUNCEMENT],
    ['From now on this call is recorded.', 'From now on this call is recorded.'],
    ['Wir nehmen das Gespräch auf.', `${RECORDING_ANNOUNCEMENT} Wir nehmen das Gespräch auf.`],
  ])('in the wording %s, is announced as a sentence of its own, then starts', async (wording, line) => {
    const { home, carrier, wired } = await recorded(wording);
    await home.setAudio('false');
    await wired.recording.begin({ sessionId: 'call-a', channelSessionRef: 'carrier-call-a' });
    const order: string[] = [];
    const start = createOperatorRecordingStart({
      sessions: wired.sessions,
      audit: async () => {},
      audioStarter: (sessionId) => wired.recording.audioStarter(sessionId),
      announcement: async () => standaloneAnnouncement(wording),
      async announce(_sessionId, said, after) {
        order.push(said, `started ${carrier.started.length}`);
        return after();
      },
    });
    await start.start('call-a', { via: 'api' });
    expect(order).toEqual([line, 'started 0']);
    expect(carrier.started).toHaveLength(1);
  });
});
