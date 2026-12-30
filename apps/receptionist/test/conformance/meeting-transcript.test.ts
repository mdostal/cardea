// Every `meeting_transcript` adapter of this build passes the one suite. There is none yet: the fake one in the tests
// proves that the suite can be passed, and the adapters of the services add themselves here.
import { describe, expect, it } from 'vitest';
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

for (const subject of [fake]) meetingTranscriptConformance(subject, { describe, it, expect });
