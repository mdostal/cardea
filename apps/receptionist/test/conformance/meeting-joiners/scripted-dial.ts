// The scripted joiner with its own runtime (as a dial-in would be) and no optional ability, for the
// meeting-join conformance suite: the cases for an ability it does not declare do not run.
import { scriptedJoinerSubject } from '../../support/scripted-joiner-subject.js';

export const subject = scriptedJoinerSubject(
  'channel.meeting-scripted-dial',
  { can_wait: false, labels_speakers: false, reports_participants: false },
  'runtime',
);
