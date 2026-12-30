// The transcript a meeting service made itself (PANT-4312, s45-after): where the looking for it stands, and asking for
// it by hand. What it says is read with the call it is in (`calls.show`), where it is under `untrusted`.
import { z } from 'zod';
import type { TranscriptStatus } from '../../meetings/transcripts/status.js';
import type { Slug } from '../../store/slug.js';
import { OperationError, RefusedOperationError } from '../registry.js';
import type { MeetingsServices, Operation, OperationContext } from '../types.js';
import { slugField } from './fields.js';
import { changedBy } from './meetings-chat.js';

const input = z.strictObject({ slug: slugField, id: z.string().min(1).max(200) });

const output = z.strictObject({
  receptionist: z.string(),
  meeting: z.string(),
  /** `none`: nothing was set up for it. `own_words`: Cardea heard the meeting itself. */
  state: z.enum(['none', 'planned', 'waiting', 'found', 'not_there', 'own_words', 'objected']),
  /** The state in plain words, with why there is none. */
  says: z.string(),
  /** What deleting the meeting does not delete. */
  stays: z.string().nullable(),
  tries: z.number().int(),
  next_at: z.string().nullable(),
  until: z.string().nullable(),
  /** How many lines are from it, and the call they are in. */
  lines: z.number().int().nullable(),
  call_id: z.string().nullable(),
  /** Whether it can be asked for now. */
  can_ask: z.boolean(),
  /** Whether the service can be asked to write one of this meeting by itself: meetings.transcript.auto. */
  can_switch: z.boolean(),
});

type Transcripts = NonNullable<MeetingsServices['transcript']>;
const transcriptOf = (ctx: OperationContext): Transcripts => {
  const service = ctx.services.meetings?.transcript;
  if (service === undefined) throw new OperationError('transcripts of meeting services are not in this build.');
  return service;
};

const noSuch = (slug: string) =>
  new RefusedOperationError(`There is no such meeting for receptionist ${slug}; run cardea meetings list ${slug}.`);

const shown = async (
  ctx: OperationContext,
  slug: Slug,
  id: string,
  status: TranscriptStatus | undefined,
): Promise<z.infer<typeof output>> => {
  if (status === undefined) throw noSuch(slug);
  const can_switch = await transcriptOf(ctx).canSwitch(ctx.home, slug, id);
  const { nextAt, callId, canAsk, ...rest } = status;
  return { receptionist: slug, meeting: id, ...rest, next_at: nextAt, call_id: callId, can_ask: canAsk, can_switch };
};

export const meetingsTranscriptStatusOperation: Operation<typeof input, typeof output> = {
  name: 'meetings.transcript.status',
  description:
    "Where the meeting service's own transcript of one meeting stands: looked for, found, or why there is none. Its lines are in the call it names, each with its source, and come back under untrusted in calls.show.",
  input,
  output,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['read'],
  mutates: false,
  async handler(ctx, { slug, id }) {
    return shown(ctx, slug, id, await transcriptOf(ctx).status(ctx.home, slug, id));
  },
};

export const meetingsTranscriptFetchOperation: Operation<typeof input, typeof output> = {
  name: 'meetings.transcript.fetch',
  description:
    "Look for the meeting service's own transcript of one meeting now, also when Cardea heard the meeting itself. The running service asks within a minute. Refused after somebody in the meeting said no, a day after it, and more often than every five minutes.",
  input,
  output,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  async handler(ctx, { slug, id }) {
    const { typedConfirmation: _none, ...by } = changedBy(ctx);
    const asked = await transcriptOf(ctx).lookFor(ctx.home, slug, id, by);
    if (asked !== undefined && !asked.ok) throw new RefusedOperationError(asked.reason);
    return shown(ctx, slug, id, asked?.status);
  },
};

const autoInput = input.extend({ state: z.enum(['on', 'off']) });
const autoOutput = z.strictObject({
  receptionist: z.string(),
  meeting: z.string(),
  state: z.enum(['on', 'off']),
  says: z.string(),
});

/** Has the service write a transcript by itself. It changes a meeting of the operator's at the service: approved each time. */
export const meetingsTranscriptAutoOperation: Operation<typeof autoInput, typeof autoOutput> = {
  name: 'meetings.transcript.auto',
  description:
    "Have the meeting service write its own transcript of one meeting that is ahead, without anybody turning it on there, or stop that. Google Meet only, in a meeting you organise, and it stays on for that room. Only some paid Google Workspace plans have transcripts: Cardea learns from Google's answer whether yours does, and says so. Requires terminal confirmation or approval.",
  input: autoInput,
  output: autoOutput,
  surfaces: { cli: true, api: true, mcp: true },
  class: 'approval_required',
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  confirm: {
    required: () => true,
    describe: ({ id, state }) =>
      state === 'on'
        ? `Have Google write a transcript by itself in the room of meeting ${id}, also of later meetings there. Everybody in them is told by Google.`
        : `Stop Google writing a transcript by itself in the room of meeting ${id}.`,
    scriptable: false,
  },
  async handler(ctx, { slug, id, state }) {
    const { typedConfirmation: _none, ...by } = changedBy(ctx);
    const done = await transcriptOf(ctx).switchOn(ctx.home, slug, { id, on: state === 'on' }, by);
    if (done === undefined) throw noSuch(slug);
    if (!done.ok) throw new RefusedOperationError(done.reason);
    return { receptionist: slug, meeting: id, state, says: done.says };
  },
};

export const MEETINGS_TRANSCRIPT_OPERATIONS = [
  meetingsTranscriptStatusOperation,
  meetingsTranscriptFetchOperation,
  meetingsTranscriptAutoOperation,
] as const;
