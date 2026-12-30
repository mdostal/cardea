// The `meeting_transcript.google-meet` adapter (PANT-4313, s45-meet-after). Nothing is typed for it: the right to read
// meetings is given on the Google card in the browser, which then adds it to the receptionists chosen there.
import type { AdapterDescriptor } from '@cardea/conversation';
import { z } from 'zod';
import type { CheckedJoiner } from '../../../meetings/joiner-check.js';
import { googleMeetTranscripts, type MeetApiOptions } from './api.js';
import { MEET_CLIENT_ID, MEET_CLIENT_SECRET, MEET_RIGHTS, MEET_TRANSCRIPTS } from './settings.js';

const HELP = [
  'Reads the transcript Google Meet wrote itself, after the meeting, for what your receptionist did not hear. It asks Google; nothing of yours has to be reachable from outside. Google writes one only when somebody in the meeting turns transcripts on, and only in some paid Google Workspace plans.',
  '',
  '1. In Google Cloud, in the project of your Google client, enable "Google Meet REST API": https://console.developers.google.com/apis/library/meet.googleapis.com',
  '2. In Cardea open Calendar, choose Google, and press "Let Cardea read meeting transcripts". Sign in with the same Google account as for the calendar.',
  '3. Google asks for one right: to read your meetings. Say no, and the calendar goes on as before.',
].join('\n');

const MISSING = {
  ok: false,
  reason: 'Cardea has no permission to read your Google meetings yet.',
  fix: 'Open Calendar in Cardea, choose Google, and press "Let Cardea read meeting transcripts".',
} as const;

export function googleMeetTranscriptDescriptor(options: MeetApiOptions = {}): AdapterDescriptor<string> {
  return {
    descriptorVersion: 1,
    id: MEET_TRANSCRIPTS,
    capability: 'meeting_transcript',
    title: "Google Meet's own transcript",
    summary:
      'Reads the transcript Google Meet wrote, after the meeting, with your own Google sign-in; it joins nothing.',
    firstParty: true,
    settingsVersion: 1,
    settingsSchema: z.strictObject({}),
    // Given for the whole install in the browser, never typed.
    secrets: [
      { name: MEET_CLIENT_ID, purpose: "The install's Google client.", required: false },
      { name: MEET_CLIENT_SECRET, purpose: 'Client secret of the same client.', required: false },
      { name: MEET_RIGHTS.read.secret, purpose: 'Permission to read your Google meetings.', required: false },
      {
        name: MEET_RIGHTS.switch.secret,
        purpose: 'Permission to have Google write a transcript, given apart.',
        required: false,
      },
    ],
    wizardSteps: [{ id: 'google-meet-transcripts', title: "Google Meet's own transcript", help: HELP, fields: [] }],
    async doctor(ctx) {
      return (await ctx.hasSecret(MEET_RIGHTS.read.secret))
        ? [{ level: 'ok', message: `${MEET_TRANSCRIPTS}: the permission to read your Google meetings is set.` }]
        : [{ level: 'fail', message: `${MEET_TRANSCRIPTS}: ${MISSING.reason}`, fix: MISSING.fix }];
    },
    async create(ctx) {
      const { secrets } = ctx;
      const check: CheckedJoiner = {
        setup: () => HELP,
        check: async () =>
          (await secrets.get(MEET_RIGHTS.read.secret)) === undefined
            ? MISSING
            : { ok: true, says: 'it has the permission to read your Google meetings.' },
      };
      return Object.assign(
        googleMeetTranscripts(
          {
            clientId: () => secrets.get(MEET_CLIENT_ID),
            clientSecret: () => secrets.get(MEET_CLIENT_SECRET),
            read: () => secrets.get(MEET_RIGHTS.read.secret),
            switch: () => secrets.get(MEET_RIGHTS.switch.secret),
          },
          options,
        ),
        check,
      );
    },
  };
}
