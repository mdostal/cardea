// Every `meeting_transcript` adapter of this build passes the one suite. The fake one in the tests
// proves that the suite can be passed; the adapters of the services add themselves here.
import { describe, expect, it } from 'vitest';
import { fakeMeet, meetTranscripts } from '../support/fake-google-meet.js';
import { fakeTranscriptService, fakeTranscripts } from '../support/fake-transcripts.js';
import { meetingTranscriptConformance, type TranscriptSubject } from './meeting-transcript.suite.js';

const fake: TranscriptSubject = {
  id: 'meeting_transcript.test',
  async create() {
    const service = fakeTranscriptService();
    return {
      platform: 'google_meet',
      transcripts: fakeTranscripts(service),
      links: ['https://meet.example.com/aaa-bbbb-ccc', 'https://meet.example.com/ddd-eeee-fff'],
      hold: (one) => void service.held.push({ id: `t${service.held.length}`, ...one }),
      refuse(reason) {
        service.missing = reason;
        return true;
      },
      setDown(down) {
        service.down = down ? {} : false;
      },
      setSilent() {
        service.silent = true;
      },
      changes: () => service.changes,
      dispose: async () => {},
    };
  },
};

const googleMeet: TranscriptSubject = {
  id: 'meeting_transcript.google-meet',
  async create() {
    const meet = fakeMeet();
    return {
      platform: 'google_meet',
      transcripts: meetTranscripts(meet),
      links: ['https://meet.google.com/aaa-bbbb-ccc', 'https://meet.google.com/ddd-eeee-fff'],
      hold: ({ link, from, to, lines, ready }) =>
        meet.hold({ code: link.slice(-12), from, to, lines, state: ready ? 'FILE_GENERATED' : 'ENDED' }),
      refuse: (reason) => meet.refuse(reason),
      setDown(down) {
        meet.answers = down ? () => new Response('{}', { status: 503 }) : undefined;
      },
      setSilent() {
        meet.answers = (_url, signal) =>
          new Promise((_, reject) => signal?.addEventListener('abort', () => reject(signal.reason)));
      },
      changes: () => meet.changes,
      dispose: async () => {},
    };
  },
};

for (const subject of [fake, googleMeet]) meetingTranscriptConformance(subject, { describe, it, expect });
