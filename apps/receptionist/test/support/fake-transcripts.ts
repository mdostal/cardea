// A meeting service that writes down what is said, for the tests of the `meeting_transcript` capability (PANT-4312),
// and an adapter that reads it. No network: every question is a counter. Invented links and names only.
import type { AdapterDescriptor } from '@cardea/conversation';
import { z } from 'zod';
import type {
  MeetingTranscripts,
  TranscriptAnswer,
  TranscriptFailure,
  TranscriptLine,
  TranscriptMissing,
} from '../../src/contracts/meeting-transcript.js';
import { ownSessions } from '../../src/meetings/transcripts/own.js';

export const TRANSCRIPT_ADAPTER = 'meeting_transcript.test';

interface HeldTranscript {
  id: string;
  link: string;
  /** When it began and ended at the service. */
  from: number;
  to: number;
  lines: TranscriptLine[];
  /** The service has finished it. */
  ready: boolean;
}

export interface FakeTranscriptService {
  held: HeldTranscript[];
  /** Why the service gives none, for every meeting; undefined while it does. */
  missing: TranscriptMissing | undefined;
  /** It gives nothing now; `wait` is what it says about when to come back. */
  down: false | { wait?: number; why?: TranscriptFailure };
  /** It takes the question and never answers. */
  silent: boolean;
  /** The questions it was asked. */
  asked: { link: string; at: number }[];
  /** What was changed at the service; stays empty. */
  readonly changes: string[];
  /** Runs while a question is on its way. */
  meanwhile?: (() => Promise<unknown>) | undefined;
  now(): number;
}

export const fakeTranscriptService = (now: () => number = Date.now): FakeTranscriptService => ({
  held: [],
  missing: undefined,
  down: false,
  silent: false,
  asked: [],
  changes: [],
  now,
});

export function fakeTranscripts(service: FakeTranscriptService): MeetingTranscripts {
  return {
    async find({ link, own, signal }): Promise<TranscriptAnswer> {
      service.asked.push({ link, at: service.now() });
      await service.meanwhile?.();
      if (service.silent)
        return new Promise((resolve) => {
          const stop = () => resolve({ kind: 'failed', reason: 'unreachable' });
          if (signal.aborted) stop();
          else signal.addEventListener('abort', stop, { once: true });
        });
      if (service.down !== false) {
        const { wait, why = 'unreachable' } = service.down;
        return { kind: 'failed', reason: why, ...(wait === undefined ? {} : { retryAfterMs: wait }) };
      }
      if (service.missing !== undefined) return { kind: 'not_there', reason: service.missing };
      const there = service.held.filter((one) => one.link === link).map((one) => ({ people: [], ...one }));
      const mine = ownSessions(own, there, service.now());
      if (mine.kind === 'none') return { kind: 'not_there', reason: mine.reason };
      if (mine.sessions.some(({ session }) => !session.ready)) return { kind: 'not_there', reason: 'not_ready' };
      return { kind: 'found', transcripts: mine.sessions.map(({ session: { id, lines } }) => ({ id, lines })) };
    },
  };
}

export const transcriptAdapter = (service: FakeTranscriptService): AdapterDescriptor<string> =>
  ({
    descriptorVersion: 1,
    id: TRANSCRIPT_ADAPTER,
    capability: 'meeting_transcript',
    title: 'Test transcripts',
    summary: 'Reads invented transcripts.',
    firstParty: true,
    settingsVersion: 1,
    settingsSchema: z.strictObject({}),
    secrets: [],
    wizardSteps: [{ id: 'test-transcripts', title: 'Test transcripts', fields: [] }],
    doctor: async () => [{ level: 'ok', message: 'ready' }],
    create: async () => fakeTranscripts(service),
  }) as AdapterDescriptor<string>;
