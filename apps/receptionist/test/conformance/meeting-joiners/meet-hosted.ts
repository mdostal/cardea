// The hosted joiner over the fake service, for the meeting-join conformance suite (J3.101).

import { HOLD_MS } from '../../../src/adapters/channel/meet-hosted/hearing.js';
import { WAIT_POLL_MS } from '../../../src/adapters/channel/meet-hosted/joiner.js';
import { MEET_HOSTED_ID } from '../../../src/adapters/channel/meet-hosted/settings.js';
import { hostedRig, TARGET } from '../../adapters/meet-hosted/rig.js';
import { type BotWay, moved, said } from '../../support/fake-hosted-bot.js';
import type { JoinOutcome, MeetingJoinSubjectFile } from '../meeting-join.suite.js';

const HOW: Partial<Record<JoinOutcome, BotWay>> = {
  joined: 'in',
  not_admitted: { over: 'call_ended', sub: 'bot_kicked_from_waiting_room' },
  locked: { over: 'fatal', sub: 'meeting_locked' },
  sign_in_required: { over: 'fatal', sub: 'meeting_requires_sign_in' },
  bad_target: { over: 'fatal', sub: 'meeting_link_invalid' },
  provider_error: { over: 'fatal', sub: 'bot_errored' },
};

export const subject: MeetingJoinSubjectFile = {
  id: MEET_HOSTED_ID,
  abilities: { can_wait: true, labels_speakers: true, reports_participants: true },
  outcomes: ['joined', 'not_admitted', 'locked', 'sign_in_required', 'bad_target', 'provider_error', 'unreachable'],
  async create() {
    let published = true;
    const rig = hostedRig({
      eventUrl: async () => (published ? 'https://desk.example.com/hooks/r/events' : undefined),
    });
    const { service, clock, joiner } = rig;
    const botId = () => service.bots.at(-1)?.id as string;
    let at = 0;
    return {
      joiner,
      target: TARGET,
      platformCalls: () => service.requests.length,
      platformLeaves: () => service.to('POST', '/leave_call/').length,
      next(outcome) {
        published = outcome !== 'unreachable';
        service.next = HOW[outcome] ?? 'in';
      },
      hold() {
        service.next = 'waiting';
      },
      admit() {
        service.move('in_call_recording');
        clock.elapse(WAIT_POLL_MS);
      },
      speak(text, speaker) {
        at += 10;
        void rig.send(said(botId(), { id: 7, name: speaker }, text, at)).then(() => clock.elapse(HOLD_MS));
      },
      participantJoins() {
        void rig.send(moved(botId(), { id: 9, name: 'Second Person' }, true));
      },
      dispose: () => joiner.dispose(),
    };
  },
};
