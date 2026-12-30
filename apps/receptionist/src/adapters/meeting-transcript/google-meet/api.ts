// Google Meet's own transcript, read after the meeting over the Meet REST API (PANT-4313, s45-meet-after), with the
// operator's own sign-in and by asking: no public address, and never the Meet Media API. What Google holds is a
// conference for each time people met in a room, its transcripts, their entries, and the people who were there; it
// deletes all of it after 30 days. Written from Google's documentation: not proven live.
import type { Secret } from '@cardea/conversation';
import { z } from 'zod';
import { CalendarReadError } from '../../../contracts/calendar.js';
import type {
  MeetingTranscripts,
  ServiceTranscript,
  SwitchAnswer,
  TranscriptAnswer,
  TranscriptFailure,
  TranscriptLine,
  TranscriptMissing,
  TranscriptRequest,
} from '../../../contracts/meeting-transcript.js';
import { ownSessions, SETTLED_MS } from '../../../meetings/transcripts/own.js';
import { type AccessTokens, createAccessTokens, type GoogleLimits, parseAnswer } from '../../calendar/google/tokens.js';
import { fetchIcsFeed } from '../../calendar/ics-feed/index.js';

const BASE = 'https://meet.googleapis.com/v2/';
/** What Google gives on one page at most: conferences, transcripts and entries; participants. */
const PAGE = '100';
const PEOPLE_PAGE = '250';
/** A meeting of a whole day has fewer. */
const PAGES_MAX = 200;
const DAY_MS = 24 * 60 * 60_000;

const when = z.iso.datetime({ offset: true }).transform((time) => Date.parse(time));
const nextPageToken = z.string().optional();
const conferences = z.object({
  nextPageToken,
  conferenceRecords: z
    .array(
      z.object({
        name: z.string().regex(/^conferenceRecords\/[\w-]{1,200}$/),
        startTime: when,
        // Unset while people are in it.
        endTime: when.optional(),
      }),
    )
    .default([]),
});
const transcripts = z.object({
  nextPageToken,
  transcripts: z
    .array(
      z.object({
        name: z.string().regex(/^conferenceRecords\/[\w-]{1,200}\/transcripts\/[\w-]{1,200}$/),
        state: z.string(),
      }),
    )
    .default([]),
});
const entries = z.object({
  nextPageToken,
  transcriptEntries: z
    .array(z.object({ participant: z.string().optional(), text: z.string().default(''), startTime: when }))
    .default([]),
});
const named = z.object({ displayName: z.string().optional() }).optional();
const participants = z.object({
  nextPageToken,
  participants: z
    .array(
      z.object({
        name: z.string(),
        earliestStartTime: when.optional(),
        // Unset while they are in it.
        latestEndTime: when.optional(),
        signedinUser: named,
        anonymousUser: named,
        phoneUser: named,
      }),
    )
    .default([]),
});
const space = z.object({
  name: z.string().regex(/^spaces\/[\w-]{1,200}$/),
  config: z
    .object({
      artifactConfig: z
        .object({ transcriptionConfig: z.object({ autoTranscriptionGeneration: z.string().optional() }).optional() })
        .optional(),
    })
    .optional(),
});
const AUTO = 'config.artifactConfig.transcriptionConfig.autoTranscriptionGeneration';

type Refusal = 'sign_in_ended' | 'no_permission' | 'api_off' | 'plan' | 'refused' | TranscriptFailure;

/** Google said no, or nothing. Closed words only: what it wrote is read for its codes and never kept. */
class MeetRefusal extends Error {
  override name = 'MeetRefusal';
  constructor(
    readonly why: Refusal,
    readonly retryAfterMs?: number,
  ) {
    super(why);
  }
}

const refusalText = z.object({
  error: z.object({
    status: z.string().optional(),
    details: z.array(z.object({ reason: z.string().optional() })).optional(),
  }),
});

function refusalOf(answer: { status: number; text: string; retryAfter: string | null }): MeetRefusal {
  const { status } = answer;
  if (status === 401) return new MeetRefusal('sign_in_ended');
  if (status === 429 || status === 408 || status >= 500) {
    const seconds = Number(answer.retryAfter);
    const why = status === 429 ? 'busy' : 'provider_error';
    return new MeetRefusal(why, seconds > 0 ? Math.min(seconds * 1000, DAY_MS) : undefined);
  }
  let said: z.infer<typeof refusalText>['error'] | undefined;
  try {
    said = refusalText.parse(JSON.parse(answer.text)).error;
  } catch {}
  // Google says "too many" with this status too.
  if (said?.status === 'RESOURCE_EXHAUSTED') return new MeetRefusal('busy');
  const reasons = said?.details?.map(({ reason }) => reason) ?? [];
  if (reasons.includes('SERVICE_DISABLED')) return new MeetRefusal('api_off');
  if (reasons.includes('ACCESS_TOKEN_SCOPE_INSUFFICIENT')) return new MeetRefusal('no_permission');
  if (said?.status === 'FAILED_PRECONDITION') return new MeetRefusal('plan');
  return new MeetRefusal('refused');
}

/** The code in a Meet link, which is how Google names the room. */
export function meetingCode(link: string): string | undefined {
  const url = URL.parse(link);
  if (url?.protocol !== 'https:' || url.hostname !== 'meet.google.com') return undefined;
  return /^\/([a-z]{3}-[a-z]{4}-[a-z]{3})\/?$/.exec(url.pathname)?.[1];
}

export interface MeetApiOptions extends GoogleLimits {
  now?: () => number;
}

export function googleMeetTranscripts(
  given: {
    clientId(): Promise<Secret | undefined>;
    clientSecret(): Promise<Secret | undefined>;
    read(): Promise<Secret | undefined>;
    switch(): Promise<Secret | undefined>;
  },
  { now = Date.now, ...limits }: MeetApiOptions = {},
): MeetingTranscripts {
  const tokens = new Map<'read' | 'switch', AccessTokens>();
  const tokensFor = async (right: 'read' | 'switch'): Promise<AccessTokens> => {
    const held = tokens.get(right);
    if (held !== undefined) return held;
    const clientId = await given.clientId();
    if (clientId === undefined) throw new MeetRefusal('no_permission');
    const made = createAccessTokens({
      clientId: clientId.reveal(),
      clientSecret: given.clientSecret,
      refreshToken: given[right],
      limits,
      now,
    });
    tokens.set(right, made);
    return made;
  };

  async function ask<T>(
    right: 'read' | 'switch',
    schema: z.ZodType<T>,
    path: string,
    params: Record<string, string>,
    signal: AbortSignal,
    body?: unknown,
  ): Promise<T> {
    const url = new URL(path, BASE);
    url.search = new URLSearchParams(params).toString();
    const own = await tokensFor(right);
    const once = async (): Promise<T> => {
      let refusal: MeetRefusal | undefined;
      try {
        const token = await own.get(signal);
        const answer = await fetchIcsFeed(url, {
          ...limits,
          signal,
          maxRedirects: 0,
          refused(said) {
            refusal = refusalOf(said);
            if (said.status === 401) own.refused(token);
          },
          request: {
            method: body === undefined ? 'GET' : 'PATCH',
            headers: {
              accept: 'application/json',
              authorization: `Bearer ${token.reveal()}`,
              ...(body === undefined ? {} : { 'content-type': 'application/json' }),
            },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          },
        });
        return parseAnswer(schema, answer);
      } catch (error) {
        if (refusal !== undefined) throw refusal;
        const reason = error instanceof CalendarReadError ? error.reason : undefined;
        if (reason === 'missing_secret') throw new MeetRefusal('no_permission');
        if (reason === 'unauthorised') throw new MeetRefusal('sign_in_ended');
        const passed = reason === 'unreachable' || reason === 'timeout' || reason === 'aborted';
        throw new MeetRefusal(passed ? 'unreachable' : 'not_understood');
      }
    };
    // A token may be refused before its time is up: one new one, and no more.
    return once().catch((error: unknown) => {
      if (error instanceof MeetRefusal && error.why === 'sign_in_ended' && !signal.aborted) return once();
      throw error;
    });
  }

  /** Every page, or nothing: half a transcript is none. */
  async function all<T extends { nextPageToken?: string | undefined }>(
    schema: z.ZodType<T>,
    path: string,
    params: Record<string, string>,
    signal: AbortSignal,
  ): Promise<T[]> {
    const pages: T[] = [];
    let pageToken: string | undefined;
    do {
      if (pages.length >= PAGES_MAX) throw new MeetRefusal('not_understood');
      const page = await ask('read', schema, path, pageToken ? { ...params, pageToken } : params, signal);
      if (page.nextPageToken && page.nextPageToken === pageToken) throw new MeetRefusal('not_understood');
      pages.push(page);
      pageToken = page.nextPageToken || undefined;
    } while (pageToken !== undefined);
    return pages;
  }

  /** The people of a conference: the label Google gives each, and when they came in first. */
  async function peopleOf(conference: string, signal: AbortSignal) {
    const pages = await all(participants, `${conference}/participants`, { pageSize: PEOPLE_PAGE }, signal);
    return pages.flatMap((page) => page.participants);
  }

  /** The conferences of the room that touch the time of this meeting, with who was in each. */
  async function conferencesOf({ link, own, signal }: TranscriptRequest) {
    const code = meetingCode(link);
    if (code === undefined) throw new MeetRefusal('refused');
    const at = (ms: number) => new Date(ms).toISOString();
    const filter = `space.meeting_code = "${code}" AND start_time >= "${at(own.startsAt - DAY_MS)}" AND start_time <= "${at(own.to)}"`;
    const pages = await all(conferences, 'conferenceRecords', { filter, pageSize: PAGE }, signal);
    const sessions = [];
    for (const { name, startTime, endTime } of pages.flatMap((page) => page.conferenceRecords)) {
      if ((endTime ?? Number.POSITIVE_INFINITY) <= own.from) continue;
      const people = await peopleOf(name, signal);
      sessions.push({
        name,
        who: people,
        from: startTime,
        to: endTime,
        people: people.flatMap(({ earliestStartTime: came, latestEndTime: left }) =>
          came === undefined ? [] : [{ came, left }],
        ),
      });
    }
    return sessions;
  }

  async function linesOf(
    transcript: string,
    people: Awaited<ReturnType<typeof peopleOf>>,
    signal: AbortSignal,
  ): Promise<TranscriptLine[]> {
    // Also of somebody by phone or without an account; without a label, nobody is named.
    const names = new Map(
      people.map((one) => [one.name, (one.signedinUser ?? one.anonymousUser ?? one.phoneUser)?.displayName]),
    );
    const pages = await all(entries, `${transcript}/entries`, { pageSize: PAGE }, signal);
    return pages
      .flatMap((page) => page.transcriptEntries)
      .map(({ participant, text, startTime }) => {
        const speaker = participant === undefined ? undefined : names.get(participant);
        return { at: startTime, text, ...(speaker ? { speaker } : {}) };
      });
  }

  async function found(meeting: TranscriptRequest): Promise<TranscriptAnswer> {
    const { signal } = meeting;
    const none = (reason: TranscriptMissing): TranscriptAnswer => ({ kind: 'not_there', reason });
    const mine = ownSessions(meeting.own, await conferencesOf(meeting), now());
    if (mine.kind === 'none') return none(mine.reason);
    const listed = [];
    let settled = true;
    for (const { session, from, to } of mine.sessions) {
      if (session.to === undefined) return none('not_ready');
      settled &&= now() >= session.to + SETTLED_MS;
      const pages = await all(transcripts, `${session.name}/transcripts`, { pageSize: PAGE }, signal);
      for (const { name, state } of pages.flatMap((page) => page.transcripts)) {
        if (state !== 'FILE_GENERATED') return none('not_ready');
        listed.push({ name, people: session.who, from, to });
      }
    }
    if (listed.length === 0) return none(settled ? 'transcription_off' : 'not_ready');
    const read: ServiceTranscript[] = [];
    for (const { name, people, from, to } of listed) {
      const all = await linesOf(name, people, signal);
      const lines = all.filter(({ at }) => at >= from && at < to);
      read.push({ id: name, lines, cut: lines.length < all.length });
    }
    return { kind: 'found', transcripts: read };
  }

  return {
    async find(meeting) {
      try {
        return await found(meeting);
      } catch (error) {
        const { why, retryAfterMs } = error instanceof MeetRefusal ? error : new MeetRefusal('not_understood');
        switch (why) {
          case 'sign_in_ended':
          case 'no_permission':
            return { kind: 'not_there', reason: 'sign_in_ended' };
          case 'api_off':
            return { kind: 'not_there', reason: 'api_off' };
          case 'plan':
          case 'refused':
            return { kind: 'not_there', reason: 'no_right' };
          default:
            return { kind: 'failed', reason: why, ...(retryAfterMs === undefined ? {} : { retryAfterMs }) };
        }
      }
    },

    async switchOn({ link, on, signal }): Promise<SwitchAnswer> {
      const code = meetingCode(link);
      if (code === undefined) return 'refused';
      const wanted = on ? 'ON' : 'OFF';
      try {
        const { name } = await ask('switch', space, `spaces/${code}`, {}, signal);
        const config = { artifactConfig: { transcriptionConfig: { autoTranscriptionGeneration: wanted } } };
        const after = await ask('switch', space, name, { updateMask: AUTO }, signal, { config });
        // Taken without a word and not as asked: turned on, that is how a plan without transcripts would answer.
        const now = after.config?.artifactConfig?.transcriptionConfig?.autoTranscriptionGeneration;
        if (now === wanted) return 'done';
        return on ? 'not_included' : 'still_on';
      } catch (error) {
        const why = error instanceof MeetRefusal ? error.why : 'not_understood';
        if (why === 'plan') return on ? 'not_included' : 'refused';
        return why === 'busy' || why === 'provider_error' || why === 'not_understood' ? 'unreachable' : why;
      }
    },
  };
}
