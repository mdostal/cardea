// The hosted joiner over the fake service, joined or about to join (j3-hosted-bot-join tests). Invented
// links and placeholder names only; the clock is fake and moves when a test says so.
import { Secret, type SpeechRequest, type TtsAdapter } from '@cardea/conversation';
import { createHostedBots } from '../../../src/adapters/channel/meet-hosted/bots.js';
import { createMeetHostedJoiner, type MeetHostedDeps } from '../../../src/adapters/channel/meet-hosted/joiner.js';
import type {
  JoinResult,
  MeetingStateSignal,
  MeetingUtterance,
  TextMeetingMedia,
} from '../../../src/contracts/index.js';
import { meetingClock, settle } from '../../meetings/rig.js';
import {
  fakeHostedBot,
  HOSTED_KEY,
  HOSTED_SIGNING,
  PUBLIC_URL,
  type Signing,
  signed,
} from '../../support/fake-hosted-bot.js';
import { EXAMPLE_TARGET_LINK } from '../../support/scripted-joiner.js';

export const OWN_NAME = 'Example Desk (AI assistant)';
export const MEETING = 'meeting-hosted-0001';
export const TARGET = { platform: 'zoom' as const, link: EXAMPLE_TARGET_LINK, displayName: OWN_NAME };
export const EVENT_URL = `${PUBLIC_URL}/hooks/route-example/events`;
/** A moment in 2026, so that signed times are real ones. */
export const START = Date.parse('2026-12-14T09:00:00Z');

/** An MP3 of `frames` silent frames, 24 ms each. */
export const mp3 = (frames: number): Uint8Array => {
  const frame = Buffer.alloc(96);
  frame.set([0xff, 0xf3, 0x44, 0xc4]);
  return Buffer.concat(Array.from({ length: frames }, () => frame));
};

/** A voice that gives `frames` frames for everything and remembers what it was asked. */
export function fakeVoice(frames = 50, formats: TtsAdapter['formats'] = ['mp3', 'wav']) {
  const asked: SpeechRequest[] = [];
  const voice: TtsAdapter = {
    id: 'tts.scripted',
    formats,
    maxChars: 2_000,
    async speak(request) {
      asked.push(request);
      return { audio: mp3(frames), format: request.format };
    },
  };
  return { voice, asked };
}

export function hostedRig(overrides: Partial<MeetHostedDeps> = {}) {
  const service = fakeHostedBot();
  const clock = meetingClock(START);
  const { voice, asked } = fakeVoice();
  const deps: MeetHostedDeps = {
    region: 'us-west-2',
    apiKey: Secret.of(HOSTED_KEY),
    signingSecret: Secret.of(HOSTED_SIGNING),
    voice,
    eventUrl: async () => EVENT_URL,
    bots: createHostedBots(),
    maxMinutes: 60,
    clock,
    fetchImpl: service.fetch,
    ...overrides,
  };
  const joiner = createMeetHostedJoiner(deps);
  const abort = new AbortController();
  let waits = 0;
  const now = () => Math.floor(clock.now() / 1000);
  const receive = joiner.routeHandlers.http?.events;
  if (receive === undefined) throw new Error('the joiner has no event route');
  return {
    deps,
    service,
    clock,
    joiner,
    abort,
    asked,
    now,
    waits: () => waits,
    join: (meetingId = MEETING): Promise<JoinResult> =>
      joiner.join({
        meetingId,
        target: TARGET,
        signal: abort.signal,
        onWaiting: () => {
          waits += 1;
        },
      }),
    /** Joins and listens. */
    async inside() {
      const result = await this.join();
      if (result.state !== 'joined' || result.media.kind !== 'text') throw new Error(`not joined: ${result.state}`);
      const media: TextMeetingMedia = result.media;
      const heard: MeetingUtterance[] = [];
      const states: MeetingStateSignal[] = [];
      media.onUtterance((utterance) => void heard.push(utterance));
      media.onState((state) => void states.push(state));
      return { media, heard, states, botId: service.bots.at(-1)?.id as string };
    },
    /** Sends one event, signed now unless told otherwise; resolves with the status it got. */
    async send(event: unknown, how: Partial<Signing> = {}) {
      return (await receive(signed(event, { at: now(), ...how }))).status;
    },
    /** Moves the clock by `ms` in steps of at most 500 ms, letting the service answer in between. */
    async pass(ms: number) {
      for (let done = 0; done < ms; done += 500) {
        clock.elapse(Math.min(500, ms - done));
        await settle(6);
      }
    },
  };
}
