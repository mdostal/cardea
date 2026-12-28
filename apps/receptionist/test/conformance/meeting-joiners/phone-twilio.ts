// The phone channel as a meeting-join conformance subject (j3-dial-in-join, J3.41): a join by one
// outbound call through the `twilio` SDK over the fake carrier, with the bridge scripted per outcome.
import type { MeetingJoinTarget } from '../../../src/contracts/index.js';
import { dialRig, SETTLE_SECONDS, settle, TARGET } from '../../phone/meeting-rig.js';
import type { JoinOutcome, MeetingJoinSubjectFile } from '../meeting-join.suite.js';

/** What the bridge says where the outcome is one of its own. */
const PROMPTS: Partial<Record<JoinOutcome, string>> = {
  locked: 'This meeting is locked.',
  bad_target: 'The meeting ID you entered is not valid.',
};

export const subject: MeetingJoinSubjectFile = {
  id: 'channel.phone-twilio',
  abilities: { can_wait: true, labels_speakers: false, reports_participants: false },
  outcomes: ['joined', 'locked', 'unreachable', 'bad_target', 'provider_error'],
  async create() {
    const rig = dialRig();
    let script: JoinOutcome | 'hold' = 'joined';

    /** Plays the bridge for the call that was just placed. */
    const play = async (): Promise<void> => {
      await settle(4);
      const call = rig.twilio.calls.at(-1);
      if (call === undefined) return;
      if (script === 'unreachable') {
        await call.status('busy');
        return;
      }
      await call.pickUp();
      const says = script === 'hold' ? 'Please wait for the host to start this meeting.' : PROMPTS[script];
      if (says !== undefined) await call.bridgeSays(says);
      if (script === 'joined') await rig.elapse(SETTLE_SECONDS * 1000 + 500);
    };

    const { channel } = rig;
    return {
      joiner: {
        abilities: channel.abilities,
        canJoin: (target: MeetingJoinTarget) => channel.canJoin(target),
        join(request) {
          const joining = channel.join(request);
          void play();
          return joining;
        },
        leave: (meetingId, reason) => channel.leave(meetingId, reason),
      },
      target: TARGET,
      platformCalls: () => rig.twilio.http.requests.length,
      platformLeaves: () => rig.twilio.hangUps(),
      next(outcome) {
        script = outcome;
        rig.twilio.http.setError('call.create', outcome === 'provider_error' ? { status: 500 } : undefined);
      },
      hold() {
        script = 'hold';
      },
      admit: () => void rig.twilio.last().bridgeSays('You have joined the meeting.'),
      dispose: () => rig.stop(),
    };
  },
};
