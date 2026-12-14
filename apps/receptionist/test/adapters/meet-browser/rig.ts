// The browser joiner over the fake bot, joined or about to join (j3-browser-join tests). Invented links
// and placeholder names only; the clock is fake and moves when a test says so.
import { createMeetBrowserJoiner } from '../../../src/adapters/channel/meet-browser/joiner.js';
import type {
  JoinResult,
  MeetingStateSignal,
  MeetingUtterance,
  TextMeetingMedia,
} from '../../../src/contracts/index.js';
import { meetingClock, settle } from '../../meetings/rig.js';
import { fakeMeetBot } from '../../support/fake-meet-bot.js';
import { EXAMPLE_TARGET_LINK } from '../../support/scripted-joiner.js';

export const BOT_URL = 'http://127.0.0.1:8765';
export const OWN_NAME = 'Example Desk (AI assistant)';
export const MEETING = 'meeting-browser-0001';
export const TARGET = { platform: 'zoom' as const, link: EXAMPLE_TARGET_LINK, displayName: OWN_NAME };

export function browserRig() {
  const bot = fakeMeetBot();
  const clock = meetingClock();
  const joiner = createMeetBrowserJoiner({ botUrl: BOT_URL, clock, openWire: bot.openWire });
  const abort = new AbortController();
  let waits = 0;
  return {
    bot,
    clock,
    joiner,
    abort,
    waits: () => waits,
    join: (): Promise<JoinResult> =>
      joiner.join({
        meetingId: MEETING,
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
      return { media, heard, states };
    },
    /** Moves the clock by `ms` in steps of one second, letting the bot answer in between. */
    async pass(ms: number) {
      for (let done = 0; done < ms; done += 1_000) {
        clock.elapse(Math.min(1_000, ms - done));
        await settle(6);
      }
    },
    toolCalls: (tool: string) => bot.calls.filter((call) => call.tool === tool).length,
  };
}
