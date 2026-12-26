// The operator's call screen (s24-screen-shell): one read of what the screen's overview and Cardea panel show
// for a meeting, for a script or an AI client that has no browser.
//
// - `screen.show` returns the meeting's state and times, its purpose, who is on (the latest roster the running
//   service saw: names, recorders as a count, whether every name could be read) and the inside step's private
//   notes. Names, the purpose and the notes are outside text: they come back only under `untrusted`.
// - The purpose is the meeting title from the operator's own calendar, else none. A meeting record does not name
//   its booking yet, so the booking brief's private part is not read here (s24-research brings the brief).
// - Who is on and the notes live in the memory of the process that runs the meetings. A process that runs none
//   (the CLI, stdio MCP) answers with the record only and `live: false`.
// - `listening` says whether the screen's steps may run (s24-listening-gate): only while Cardea is announced and
//   listening there; else why not, and who stopped it. Null in a process that runs no meetings.
import { z } from 'zod';
import { untrusted } from '../../control/untrusted.js';
import { COMPANION_NOTE_KINDS, SCREEN_HEARING, SCREEN_STOP_CAUSES } from '../../events/types.js';
import { MEETING_STORE_STATES } from '../../meetings/store.js';
import { RefusedOperationError } from '../registry.js';
import type { Operation } from '../types.js';
import { slugField } from './fields.js';
import { meetingsOf } from './meetings.js';
import { recordIdField } from './records.js';

const showInput = z.strictObject({ slug: slugField, id: recordIdField });
const showOutput = z.strictObject({
  meeting: z.strictObject({
    id: z.string(),
    state: z.enum(MEETING_STORE_STATES),
    starts_at: z.string(),
    /** The scheduled end, when the calendar has one. */
    ends_at: z.string().nullable(),
  }),
  /** Where the purpose came from: the operator's calendar title, or none ("No purpose given"). */
  purpose_from: z.enum(['title', 'none']),
  purpose: untrusted(z.string(), { source: 'party' }).nullable(),
  /** False in a process that runs no meetings: `people` is then null and `notes` empty. */
  live: z.boolean(),
  /** The latest roster, besides the assistant; null when none was seen. */
  people: z
    .strictObject({
      names: z.array(untrusted(z.string(), { source: 'party' })),
      /** Everyone besides the assistant, recorders included; more than `names` when some could not be read. */
      count: z.number().int().nonnegative(),
      recorders: z.number().int().nonnegative(),
      complete: z.boolean(),
      at: z.string(),
    })
    .nullable(),
  /** Whether the screen's steps may run in this meeting, and why not (s24-listening-gate). */
  listening: z
    .strictObject({
      state: z.enum(['listening', 'stopped']),
      /** How Cardea hears the meeting while listening. */
      via: z.enum(SCREEN_HEARING).nullable(),
      reason: z.enum(['not_in_call', 'listening_stopped', 'ended']).nullable(),
      /** Who stopped listening, in the meeting state's words. */
      cause: z.enum(SCREEN_STOP_CAUSES).nullable(),
    })
    .nullable(),
  notes: z.array(
    z.strictObject({
      id: z.string(),
      kind: z.enum(COMPANION_NOTE_KINDS),
      note: untrusted(z.string(), { source: 'companion_note' }).nullable(),
      at: z.string(),
    }),
  ),
});

/** What the call screen shows for one meeting, without a model. */
export const screenShowOperation: Operation<typeof showInput, typeof showOutput> = {
  name: 'screen.show',
  description:
    "What the operator's call screen shows for one meeting: its state and times, its purpose, who is on (recorders counted apart) and the internal assistant's private notes, and whether the screen's steps may run (only while Cardea is announced and listening). Names, the purpose and the notes come back under untrusted.",
  input: showInput,
  output: showOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  // The private notes and the names on a call, like the event stream that carries them live.
  scopes: ['read_sensitive'],
  mutates: false,
  async handler(ctx, { slug, id }) {
    const found = await meetingsOf(ctx).show(ctx.home, slug, id);
    if (found === undefined)
      throw new RefusedOperationError(`There is no such meeting for ${slug}; run cardea meetings list ${slug}.`);
    const { meeting } = found;
    const screen = await ctx.services.screen?.(ctx.home, slug);
    const seen = screen?.meeting(meeting.id);
    const listening = screen?.listening(meeting.id);
    const title = meeting.title?.trim() ? meeting.title : null;
    return {
      meeting: {
        id: meeting.id,
        state: meeting.state,
        starts_at: meeting.startsAt,
        ends_at: meeting.endsAt || null,
      },
      purpose_from: title === null ? ('none' as const) : ('title' as const),
      purpose: title,
      live: screen !== undefined,
      people:
        seen?.people === undefined
          ? null
          : {
              names: seen.people.names.map((name) => name.text),
              count: seen.people.people + seen.people.recorders,
              recorders: seen.people.recorders,
              complete: seen.people.complete,
              at: seen.people.at,
            },
      listening:
        listening === undefined
          ? null
          : listening.state === 'listening'
            ? { state: 'listening' as const, via: listening.via, reason: null, cause: null }
            : {
                state: 'stopped' as const,
                via: null,
                reason: listening.reason,
                cause: listening.reason === 'listening_stopped' ? listening.cause : null,
              },
      notes: (seen?.notes ?? []).map((note) => ({
        id: note.id,
        kind: note.kind,
        note: note.note?.text ?? null,
        at: note.at,
      })),
    };
  },
};

export const SCREEN_OPERATIONS = [screenShowOperation] as const;
