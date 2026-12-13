// The scripted joiner with a text media and every ability, for the meeting-join conformance suite.
import { scriptedJoinerSubject } from '../../support/scripted-joiner-subject.js';

export const subject = scriptedJoinerSubject(
  'channel.meeting-scripted',
  { can_wait: true, labels_speakers: true, reports_participants: true },
  'text',
);
