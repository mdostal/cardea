// Google Meet's REST API and Google's token address, as far as transcripts go, held in memory (PANT-4313). Written from
// Google's documentation; no test talks to Google. Invented rooms and names only.
import { Secret } from '@cardea/conversation';
import { googleMeetTranscripts } from '../../src/adapters/meeting-transcript/google-meet/index.js';
import type { TranscriptLine, TranscriptMissing } from '../../src/contracts/meeting-transcript.js';

type Person = { signedinUser?: object; anonymousUser?: object; phoneUser?: object };
export interface FakeConference {
  code: string;
  from: number;
  /** Undefined while it is on. */
  to: number | undefined;
  lines: (TranscriptLine & { person?: Person; came?: number; left?: number })[];
  /** When people came in who said nothing. */
  others?: number[];
  state?: string;
  /** Nobody turned transcripts on. */
  off?: boolean;
}

export const json = (value: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json', ...headers } });
export const refusal = (status: number, code: string, reason?: string) =>
  json(
    { error: { code: status, status: code, message: 'words of Google', details: reason ? [{ reason }] : [] } },
    status,
  );

export function fakeMeet(pageSize = 100) {
  const conferences: FakeConference[] = [];
  const iso = (ms: number) => new Date(ms).toISOString();
  const meet = {
    conferences,
    asked: [] as URL[],
    changes: [] as string[],
    tokens: 0,
    /** What it answers instead, for every address but the token's. */
    answers: undefined as ((url: URL, signal: AbortSignal | undefined) => Response | Promise<Response>) | undefined,
    tokenAnswer: undefined as (() => Response) | undefined,
    /** What the room's own setting is after it was asked to be changed. */
    takes: (wanted: string): string | undefined => wanted,
    hold: (one: FakeConference) => void conferences.push(one),
    refuse(reason: Exclude<TranscriptMissing, 'not_ready'>): boolean {
      const refused = {
        no_right: refusal(403, 'PERMISSION_DENIED'),
        sign_in_ended: refusal(403, 'PERMISSION_DENIED', 'ACCESS_TOKEN_SCOPE_INSUFFICIENT'),
        api_off: refusal(403, 'PERMISSION_DENIED', 'SERVICE_DISABLED'),
      } as Partial<Record<TranscriptMissing, Response>>;
      const answer = refused[reason];
      if (answer === undefined) return false;
      meet.answers = () => answer.clone();
      return true;
    },
    fetch: async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const url = new URL(String(input));
      if (url.href === 'https://oauth2.googleapis.com/token') {
        meet.tokens += 1;
        return meet.tokenAnswer?.() ?? json({ access_token: `access-${meet.tokens}`, expires_in: 3600 });
      }
      if (url.origin !== 'https://meet.googleapis.com') throw new Error('nothing else is asked');
      meet.asked.push(url);
      if (meet.answers !== undefined) return meet.answers(url, init?.signal ?? undefined);
      const path = url.pathname.replace('/v2/', '');
      if (init?.method === 'PATCH') {
        const wanted = JSON.parse(String(init.body)).config.artifactConfig.transcriptionConfig
          .autoTranscriptionGeneration as string;
        meet.changes.push(`${path} ${url.searchParams.get('updateMask')} ${wanted}`);
        const autoTranscriptionGeneration = meet.takes(wanted);
        return json({
          name: path,
          config: { artifactConfig: { transcriptionConfig: { autoTranscriptionGeneration } } },
        });
      }
      if (path.startsWith('spaces/')) return json({ name: 'spaces/room-one' });
      const page = (key: string, all: unknown[]) => {
        const at = Number(url.searchParams.get('pageToken') ?? 0);
        const next = at + pageSize;
        return json({ [key]: all.slice(at, next), ...(next < all.length ? { nextPageToken: String(next) } : {}) });
      };
      if (path === 'conferenceRecords') {
        const filter = url.searchParams.get('filter') ?? '';
        const [, code, after, before] =
          /^space\.meeting_code = "([^"]+)" AND start_time >= "([^"]+)" AND start_time <= "([^"]+)"$/.exec(filter) ??
          [];
        if (!code || !after || !before) return refusal(400, 'INVALID_ARGUMENT');
        const found = conferences
          .map((one, n) => ({ one, name: `conferenceRecords/c${n}` }))
          .filter(({ one }) => one.code === code && one.from >= Date.parse(after) && one.from <= Date.parse(before))
          .map(({ one, name }) => ({
            name,
            startTime: iso(one.from),
            ...(one.to === undefined ? {} : { endTime: iso(one.to) }),
          }))
          .reverse();
        return page('conferenceRecords', found);
      }
      const [, record = '', rest = ''] = /^(conferenceRecords\/c\d+)\/(.+)$/.exec(path) ?? [];
      const conference = conferences[Number(record.slice('conferenceRecords/c'.length))];
      if (conference === undefined) return refusal(404, 'NOT_FOUND');
      if (rest === 'transcripts')
        return page(
          'transcripts',
          conference.off ? [] : [{ name: `${record}/transcripts/t0`, state: conference.state ?? 'FILE_GENERATED' }],
        );
      if (rest === 'participants')
        return page(
          'participants',
          [
            ...conference.lines,
            ...(conference.others ?? []).map((came) => ({
              came,
              left: undefined,
              person: undefined,
              speaker: 'Quiet Example',
            })),
          ].map(({ speaker, person, came, left }, n) => ({
            name: `${record}/participants/p${n}`,
            // Whoever is not said to have come later was there from the beginning.
            earliestStartTime: iso(came ?? conference.from),
            ...(left === undefined && conference.to === undefined
              ? {}
              : { latestEndTime: iso(left ?? (conference.to as number)) }),
            ...(person ?? { signedinUser: { user: `users/${n}`, displayName: speaker } }),
          })),
        );
      if (rest === 'transcripts/t0/entries')
        return page(
          'transcriptEntries',
          conference.lines.map(({ at, text }, n) => ({
            name: `${record}/transcripts/t0/entries/e${n}`,
            participant: `${record}/participants/p${n}`,
            text,
            languageCode: 'en-US',
            startTime: iso(at),
          })),
        );
      return refusal(404, 'NOT_FOUND');
    },
  };
  return meet;
}
export type FakeMeet = ReturnType<typeof fakeMeet>;

const held = (value: string | undefined) => async () => (value === undefined ? undefined : Secret.of(value));

/** The adapter with both rights, unless one is taken away. */
export const meetTranscripts = (
  meet: FakeMeet,
  {
    read = 'read-grant',
    settings = 'settings-grant',
    now,
  }: { read?: string | null; settings?: string | null; now?: () => number } = {},
) =>
  googleMeetTranscripts(
    {
      clientId: held('1234-example.apps.googleusercontent.com'),
      clientSecret: held('example-client-secret'),
      read: held(read ?? undefined),
      switch: held(settings ?? undefined),
    },
    { fetchImpl: meet.fetch, now: now ?? (() => Date.parse('2027-03-02T18:00:00.000Z')) },
  );
