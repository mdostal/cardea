// The browser joiner over the fake bot, for the meeting-join conformance suite (J3.92). The abilities are
// the ones the build-time check of the bot confirmed.
import { createMeetBrowserJoiner, WAIT_POLL_MS } from '../../../src/adapters/channel/meet-browser/joiner.js';
import { MEET_BROWSER_ID } from '../../../src/adapters/channel/meet-browser/settings.js';
import { meetingClock } from '../../meetings/rig.js';
import { type BotJoin, fakeMeetBot } from '../../support/fake-meet-bot.js';
import { EXAMPLE_TARGET_LINK } from '../../support/scripted-joiner.js';
import type { JoinOutcome, MeetingJoinSubjectFile } from '../meeting-join.suite.js';

const HOW: Partial<Record<JoinOutcome, BotJoin>> = {
  joined: 'in',
  not_admitted: 'denied',
  locked: 'locked',
  sign_in_required: 'sign_in',
  bad_target: 'not_found',
  provider_error: 'crashed',
};

export const subject: MeetingJoinSubjectFile = {
  id: MEET_BROWSER_ID,
  abilities: { can_wait: true, labels_speakers: true, reports_participants: true },
  outcomes: ['joined', 'not_admitted', 'locked', 'sign_in_required', 'bad_target', 'provider_error', 'unreachable'],
  async create() {
    const bot = fakeMeetBot();
    const clock = meetingClock();
    const joiner = createMeetBrowserJoiner({ botUrl: 'http://127.0.0.1:8765', clock, openWire: bot.openWire });
    let at = 0;
    return {
      joiner,
      target: { platform: 'zoom', link: EXAMPLE_TARGET_LINK, displayName: 'Example Desk (AI assistant)' },
      platformCalls: () => bot.connections + bot.calls.length,
      platformLeaves: () => bot.calls.filter(({ tool }) => tool === 'leave_meeting').length,
      next(outcome) {
        bot.state = outcome === 'unreachable' ? 'gone' : 'up';
        bot.next = HOW[outcome] ?? 'in';
      },
      hold() {
        bot.next = 'waiting';
      },
      admit() {
        bot.admit();
        clock.elapse(WAIT_POLL_MS);
      },
      speak(text, speaker) {
        at += 10;
        bot.hear([{ text, speaker, start: at, end: at + 2 }]);
      },
      participantJoins() {
        bot.people = [...bot.people, 'Second Person'];
        // The people are counted at every third beat; each beat waits for the one before it.
        void (async () => {
          for (let i = 0; i < 3; i += 1) {
            clock.elapse(5_000);
            await new Promise<void>((resolve) => setImmediate(resolve));
            await new Promise<void>((resolve) => setImmediate(resolve));
          }
        })();
      },
      dispose: () => joiner.dispose(),
    };
  },
};
