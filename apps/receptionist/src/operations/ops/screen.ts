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
// - The points step's output (s24-points): quick points (with whether the operator hid or pinned each), the agreed
//   and open list, the names and hosts heard, and the screen's spend in the call. Their text is outside text.
// - `screen.point.hide` and `screen.point.pin` hide or pin one of Cardea's points, or undo either; never its text.
// - `own_notes` are the operator's own notes on the meeting (s24-own-notes), read from the receptionist's file in
//   any process. `screen.note.add`, `.edit`, `.delete` and `.pin` change them on the CLI and the API; none is an
//   MCP tool (src/control/exclusions.ts): an own note is the operator's own word, never an AI client's.
// - Every note is registered with the wall the meeting's outside step checks against (`screen/notes-wall.ts`), so
//   that step can never carry its words into the room (S24.21). A note works whatever the listening gate says. From
//   a process that runs no meetings (the CLI) the note is kept and open screens show it on their next read, not
//   within the second.
// - `screen.ask` hands the operator's question to Cardea in a meeting the running service holds (s24-ask-cardea):
//   one question at a time per call, one short answer that names the call lines and entries it came from, for the
//   operator only. It is on the CLI and the API, never an MCP tool (src/control/exclusions.ts): an AI client
//   driving the inside step would be the boundary of s22 (D114) crossed. `screen.show` returns the questions and
//   answers so far under `asks`; an answer is outside text.
import { z } from 'zod';
import { untrusted } from '../../control/untrusted.js';
import {
  COMPANION_NOTE_KINDS,
  SCREEN_AGENDA_KINDS,
  SCREEN_ANSWER_STATES,
  SCREEN_HEARING,
  SCREEN_LOOKUP_REASONS,
  SCREEN_LOOKUP_STATES,
  SCREEN_STOP_CAUSES,
} from '../../events/types.js';
import { meetingBrief } from '../../meetings/findings.js';
import { createMeetingStore, MEETING_STORE_STATES } from '../../meetings/store.js';
import { ASK_TIMEOUT_MS, type KeptAnswer, QUESTION_MAX_CHARS } from '../../screen/ask.js';
import type { ScreenLookup } from '../../screen/lookup.js';
import {
  createScreenNoteStore,
  SCREEN_NOTE_MAX_CHARS,
  ScreenNoteRefusal,
  type ScreenNoteStore,
  type StoredScreenNote,
} from '../../screen/notes.js';
import type { OwnNoteChange } from '../../screen/room.js';
import { screenOf } from '../../settings/screen.js';
import { readSettings } from '../../settings/service.js';
import { openReceptionistFile } from '../../store/receptionist-store.js';
import type { Slug } from '../../store/slug.js';
import { RefusedOperationError } from '../registry.js';
import type { Operation, OperationContext } from '../types.js';
import { slugField } from './fields.js';
import { meetingsOf } from './meetings.js';
import { recordIdField } from './records.js';

/** One own note as every surface returns it: the text is the operator's, still marked as data. */
const ownNoteOutput = z.strictObject({
  id: z.string(),
  text: untrusted(z.string(), { source: 'operator' }),
  pinned: z.boolean(),
  created_at: z.string(),
  /** When the text was last changed; null when it never was. */
  edited_at: z.string().nullable(),
});

const ownNoteOf = (note: StoredScreenNote): z.infer<typeof ownNoteOutput> => ({
  id: note.id,
  text: note.text,
  pinned: note.pinned,
  created_at: note.createdAt,
  edited_at: note.editedAt,
});

const showInput = z.strictObject({ slug: slugField, id: recordIdField });

/**
 * One lookup as every surface returns it: the host and the description came from outside. The page's description is
 * a shorthand property, so the registry's scan of operation descriptions does not take it for one.
 */
const description = untrusted(z.string(), { source: 'party' }).nullable();
const lookupOutput = z.strictObject({
  id: z.string(),
  state: z.enum(SCREEN_LOOKUP_STATES),
  reason: z.enum(SCREEN_LOOKUP_REASONS).nullable(),
  candidate: z.string().nullable(),
  host: untrusted(z.string(), { source: 'party' }).nullable(),
  description,
  /** When it was asked, or for a found one when the page was read. */
  at: z.string(),
});

const lookupOf = (lookup: ScreenLookup): z.infer<typeof lookupOutput> => {
  const description = lookup.description?.text ?? null;
  return {
    id: lookup.id,
    state: lookup.state,
    reason: lookup.reason ?? null,
    candidate: lookup.candidateId ?? null,
    host: lookup.host?.text ?? null,
    description,
    at: lookup.at,
  };
};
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
  /** Cardea's quick points, oldest first; `lines` are the numbers of the call lines each came from. */
  points: z.array(
    z.strictObject({
      id: z.string(),
      text: untrusted(z.string(), { source: 'companion_note' }).nullable(),
      lines: z.array(z.number().int()),
      hidden: z.boolean(),
      pinned: z.boolean(),
      at: z.string(),
    }),
  ),
  /** What the meeting agreed and what is still open; an item that moved keeps its id. */
  agenda: z.array(
    z.strictObject({
      id: z.string(),
      kind: z.enum(SCREEN_AGENDA_KINDS),
      text: untrusted(z.string(), { source: 'companion_note' }).nullable(),
      lines: z.array(z.number().int()),
      at: z.string(),
    }),
  ),
  /** Names and web addresses somebody said, which a lookup may take. */
  candidates: z.array(
    z.strictObject({
      id: z.string(),
      text: untrusted(z.string(), { source: 'party' }).nullable(),
      lines: z.array(z.number().int()),
      at: z.string(),
    }),
  ),
  /** The lookups of the call (s24-research), the oldest first: the host and, when found, the page's description. */
  lookups: z.array(lookupOutput),
  /**
   * The public part of the brief of the booking this meeting came from (D109), each claim with the page it came from;
   * null when there is none ("No brief for this meeting"). Never the operator's private notes.
   */
  brief: z
    .strictObject({
      claims: z.array(
        z.strictObject({
          claim: untrusted(z.string(), { source: 'party' }),
          source: untrusted(z.string(), { source: 'party' }),
        }),
      ),
    })
    .nullable(),
  /** The screen's spend in the call so far against `screen.spend_cents`; null before its first model call. */
  spend: z
    .strictObject({
      spent_cents: z.number().int().nonnegative(),
      limit_cents: z.number().int().nonnegative(),
      stopped: z.boolean(),
    })
    .nullable(),
  /** The operator's own notes on the meeting, the oldest first; kept on the record after the call. */
  own_notes: z.array(ownNoteOutput),
  /** The operator's questions to Cardea with its answers, the oldest first; `thinking` until the answer comes. */
  asks: z.array(
    z.strictObject({
      id: z.string(),
      question: untrusted(z.string(), { source: 'operator' }).nullable(),
      state: z.enum(['thinking', ...SCREEN_ANSWER_STATES]),
      answer: untrusted(z.string(), { source: 'companion_note' }).nullable(),
      lines: z.array(z.number().int()),
      entries: z.array(z.string()),
      at: z.string(),
    }),
  ),
});

/** Opens the receptionist's file for one call to its notes. */
async function withNotes<T>(
  ctx: OperationContext,
  slug: Slug,
  fn: (notes: ScreenNoteStore, file: Awaited<ReturnType<typeof openReceptionistFile>>) => Promise<T>,
): Promise<T> {
  const file = await openReceptionistFile(ctx.home, slug);
  try {
    return await fn(createScreenNoteStore(file.store), file);
  } catch (error) {
    if (error instanceof ScreenNoteRefusal) throw new RefusedOperationError(error.message);
    throw error;
  } finally {
    await file.close();
  }
}

/** What the call screen shows for one meeting, without a model. */
export const screenShowOperation: Operation<typeof showInput, typeof showOutput> = {
  name: 'screen.show',
  description:
    "What the operator's call screen shows for one meeting: its state and times, its purpose, who is on (recorders counted apart), the internal assistant's private notes, Cardea's quick points, what is agreed and still open, the names and sites heard, the lookups of the call, the public part of the booking brief with its sources, the screen's spend, and whether the screen's steps may run (only while Cardea is announced and listening). Names, the purpose, notes, points, items, candidates, lookups and brief claims come back under untrusted.",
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
    const { own, brief } = await withNotes(ctx, slug, async (notes, file) => {
      const link = (await createMeetingStore(file.store).target(meeting.id))?.link;
      return {
        own: await notes.list(meeting.id),
        brief: link === undefined ? undefined : await meetingBrief(file.store, link, meeting.startsAt),
      };
    });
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
      points: (seen?.points ?? []).map((point) => ({
        id: point.id,
        text: point.text?.text ?? null,
        lines: point.lines,
        hidden: point.hidden,
        pinned: point.pinned,
        at: point.at,
      })),
      agenda: (seen?.items ?? []).map((item) => ({
        id: item.id,
        kind: item.kind,
        text: item.text?.text ?? null,
        lines: item.lines,
        at: item.at,
      })),
      candidates: (seen?.candidates ?? []).map((candidate) => ({
        id: candidate.id,
        text: candidate.text?.text ?? null,
        lines: candidate.lines,
        at: candidate.at,
      })),
      lookups: (seen?.lookups ?? []).map(lookupOf),
      brief: brief === undefined ? null : { claims: brief.map(({ claim, source }) => ({ claim, source })) },
      spend:
        seen?.spend === undefined
          ? null
          : { spent_cents: seen.spend.spentCents, limit_cents: seen.spend.limitCents, stopped: seen.spend.stopped },
      own_notes: own.map(ownNoteOf),
      asks: (seen?.asks ?? []).map((ask) => ({
        id: ask.id,
        question: ask.question?.text ?? null,
        state: ask.state,
        answer: ask.answer?.text ?? null,
        lines: ask.lines,
        entries: ask.entries,
        at: ask.at,
      })),
    };
  },
};

const pointInput = z.strictObject({
  slug: slugField,
  id: recordIdField,
  point: z
    .string()
    .regex(/^p[1-9][0-9]{0,3}$/, 'a point id is p and a number, from screen show')
    .describe('the point id, from screen show'),
  undo: z.boolean().optional().describe('show it again, or unpin it'),
});
const pointOutput = z.strictObject({ point: z.string(), hidden: z.boolean(), pinned: z.boolean() });

/** Hides or pins one of Cardea's points in a meeting the running service holds; never changes its text. */
const pointOperation = ({
  name,
  field,
  description,
}: {
  name: 'screen.point.hide' | 'screen.point.pin';
  field: 'hidden' | 'pinned';
  description: string;
}): Operation<typeof pointInput, typeof pointOutput> => ({
  name,
  description,
  input: pointInput,
  output: pointOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  async handler(ctx, { slug, id, point, undo }) {
    const screen = await ctx.services.screen?.(ctx.home, slug);
    if (screen === undefined)
      throw new RefusedOperationError(
        'The call screen lives in the running service; hide or pin a point through its operator API.',
      );
    const changed = screen.point(id, point, field === 'hidden' ? { hidden: undo !== true } : { pinned: undo !== true });
    if (changed === undefined)
      throw new RefusedOperationError(
        `There is no point ${point} in that meeting; run cardea screen show ${slug} ${id}.`,
      );
    return { point: changed.id, hidden: changed.hidden, pinned: changed.pinned };
  },
});

export const screenPointHideOperation = pointOperation({
  name: 'screen.point.hide',
  field: 'hidden',
  description:
    "Hide one of Cardea's quick points on the call screen, or show it again with undo. Its text never changes.",
});
export const screenPointPinOperation = pointOperation({
  name: 'screen.point.pin',
  field: 'pinned',
  description: "Pin one of Cardea's quick points on the call screen, or unpin it with undo. Its text never changes.",
});

/** Tells the open screens, when this process runs the meetings; the wall hears the text first (room.ts). */
async function told(ctx: OperationContext, slug: Slug, meetingId: string, change: OwnNoteChange): Promise<boolean> {
  const screen = await ctx.services.screen?.(ctx.home, slug);
  if (screen === undefined) return false;
  screen.ownNote(meetingId, change);
  return true;
}

const noteOutput = z.strictObject({
  note: ownNoteOutput,
  /** True when open screens were told at once; false from a process that runs no meetings (they read it next). */
  live: z.boolean(),
});
const noteText = z
  .string()
  .min(1)
  .max(SCREEN_NOTE_MAX_CHARS * 4);
const noteId = recordIdField;
const EXCLUDED = { cli: true, api: true, mcp: false } as const;

const addInput = z.strictObject({ slug: slugField, id: recordIdField, text: noteText });

/** Adds one own note to a meeting's screen. */
export const screenNoteAddOperation: Operation<typeof addInput, typeof noteOutput> = {
  name: 'screen.note.add',
  description: `Add your own note to a meeting's call screen, marked as yours. Every open screen shows it within a second when the running service has the meeting; it stays on the call record after the call. At most 2000 characters. Cardea never says, sends or hands a note to a model.`,
  input: addInput,
  output: noteOutput,
  surfaces: EXCLUDED,
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  async handler(ctx, { slug, id, text }) {
    const note = await withNotes(ctx, slug, (notes) => notes.add(id, text));
    const live = await told(ctx, slug, id, { noteId: note.id, change: 'added', pinned: note.pinned, text: note.text });
    return { note: ownNoteOf(note), live };
  },
};

const editInput = z.strictObject({ slug: slugField, id: recordIdField, note: noteId, text: noteText });

/** Changes the text of one own note. */
export const screenNoteEditOperation: Operation<typeof editInput, typeof noteOutput> = {
  name: 'screen.note.edit',
  description: 'Change the text of one of your own notes on a meeting. Open screens show the new text.',
  input: editInput,
  output: noteOutput,
  surfaces: EXCLUDED,
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  async handler(ctx, { slug, id, note: noteIdGiven, text }) {
    const note = await withNotes(ctx, slug, (notes) => notes.edit(id, noteIdGiven, text));
    const live = await told(ctx, slug, id, { noteId: note.id, change: 'edited', pinned: note.pinned, text: note.text });
    return { note: ownNoteOf(note), live };
  },
};

const pinInput = z.strictObject({
  slug: slugField,
  id: recordIdField,
  note: noteId,
  /** False unpins. */
  pinned: z.boolean().default(true),
});

/** Pins one own note to the top of the notes, or unpins it. */
export const screenNotePinOperation: Operation<typeof pinInput, typeof noteOutput> = {
  name: 'screen.note.pin',
  description: 'Pin one of your own notes on a meeting to the top of the notes, or unpin it with pinned false.',
  input: pinInput,
  output: noteOutput,
  surfaces: EXCLUDED,
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  async handler(ctx, { slug, id, note: noteIdGiven, pinned }) {
    const note = await withNotes(ctx, slug, (notes) => notes.pin(id, noteIdGiven, pinned));
    const live = await told(ctx, slug, id, { noteId: note.id, change: 'pinned', pinned: note.pinned, text: note.text });
    return { note: ownNoteOf(note), live };
  },
};

const deleteInput = z.strictObject({ slug: slugField, id: recordIdField, note: noteId });
const deleteOutput = z.strictObject({ id: z.string(), deleted: z.literal(true), live: z.boolean() });

/** Deletes one own note. */
export const screenNoteDeleteOperation: Operation<typeof deleteInput, typeof deleteOutput> = {
  name: 'screen.note.delete',
  description: 'Delete one of your own notes on a meeting. Open screens drop it; it is gone from the call record.',
  input: deleteInput,
  output: deleteOutput,
  surfaces: EXCLUDED,
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  async handler(ctx, { slug, id, note: noteIdGiven }) {
    await withNotes(ctx, slug, (notes) => notes.remove(id, noteIdGiven));
    const live = await told(ctx, slug, id, { noteId: noteIdGiven, change: 'deleted', pinned: false, text: '' });
    return { id: noteIdGiven, deleted: true as const, live };
  },
};

const lookupInput = z
  .strictObject({
    slug: slugField,
    id: recordIdField,
    host: z.string().min(1).max(300).optional().describe('the host or web address to look up'),
    candidate: recordIdField.optional().describe('the candidate to look up, from screen show'),
  })
  .refine((input) => input.host !== undefined || input.candidate !== undefined, {
    message: 'name a host or a candidate',
  });
const lookupResult = z.strictObject({ lookup: lookupOutput });

/** Looks up one company host heard in a meeting, through the receptionist's lookup adapter. */
export const screenLookupOperation: Operation<typeof lookupInput, typeof lookupResult> = {
  name: 'screen.lookup',
  description:
    "Look up one company heard in a meeting on the call screen: its own homepage (lookup.homepage, the default), the page's description quoted with the host and when it was read. Only the host leaves the install, never call text. Refused for a host that is not a public company domain (an IP address, a free mail domain), when the screen's steps may not run, and past 10 lookups in a call. The description comes back under untrusted and goes to no model.",
  input: lookupInput,
  output: lookupResult,
  surfaces: EXCLUDED,
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  async handler(ctx, { slug, id, host, candidate }) {
    const screen = await ctx.services.screen?.(ctx.home, slug);
    const lookup = await ctx.services.lookup?.(ctx.home, slug);
    if (screen === undefined || lookup === undefined)
      throw new RefusedOperationError(
        'The call screen lives in the running service; look up through its operator API.',
      );
    if (candidate !== undefined && screen.meeting(id)?.candidates.some((c) => c.id === candidate) !== true)
      throw new RefusedOperationError(
        `There is no candidate ${candidate} in that meeting; run cardea screen show ${slug} ${id}.`,
      );
    const document = await withNotes(ctx, slug, async (_notes, file) => (await readSettings(file.store)).document);
    const found = await screen.lookup(
      id,
      { ...(host === undefined ? {} : { text: host }), ...(candidate === undefined ? {} : { candidateId: candidate }) },
      lookup,
      screenOf(document).spend_cents,
    );
    return { lookup: lookupOf(found) };
  },
};

const askInput = z.strictObject({
  slug: slugField,
  id: recordIdField,
  question: z
    .string()
    .min(1)
    .max(QUESTION_MAX_CHARS * 4)
    .describe('your question to Cardea, about the call so far'),
  wait: z.boolean().default(true).describe('wait for the answer (about 8 seconds at most); false returns at once'),
});
const askOutput = z.strictObject({
  ask_id: z.string(),
  /** `thinking` when the answer was not waited for, or did not come in time: it follows on the stream. */
  state: z.enum(['thinking', ...SCREEN_ANSWER_STATES]),
  answer: untrusted(z.string(), { source: 'companion_note' }).nullable(),
  /** The numbers of the call lines the answer came from. */
  lines: z.array(z.number().int()),
  /** The entries it came from: `b<n>` a brief line, `n:<id>` a private note, `o:<id>` your note, `k:<id>` knowledge, `p:<id>` a point or an agenda item. */
  entries: z.array(z.string()),
});

/** Asks Cardea one question in a meeting the running service holds. */
export const screenAskOperation: Operation<typeof askInput, typeof askOutput> = {
  name: 'screen.ask',
  description:
    'Ask Cardea a question about a meeting it is in, for you alone: one question at a time per call, one answer of at most 600 characters naming the call lines and entries it came from, or "I could not find that in the call". Nothing is said in the meeting. The answer comes back under untrusted and counts in the screen\'s spend.',
  input: askInput,
  output: askOutput,
  surfaces: EXCLUDED,
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  async handler(ctx, { slug, id, question, wait }) {
    const screen = await ctx.services.screen?.(ctx.home, slug);
    if (screen === undefined)
      throw new RefusedOperationError('Cardea answers in the running service; ask through its operator API.');
    const taken = ctx.sharedPage ? screen.askShared(id, question) : screen.ask(id, question);
    if (taken.state === 'no_step')
      throw new RefusedOperationError(
        'Cardea is not sitting in that meeting with a model and the call screen, so nothing can answer.',
      );
    if (taken.state === 'busy') throw new RefusedOperationError(`${taken.message}; ask again when it has answered.`);
    if (taken.state === 'stopped')
      throw new RefusedOperationError(
        "Cardea cannot answer now: it never listened in that meeting, answering after a stop is off, or the screen's spend for the call is used up.",
      );
    if (taken.state === 'empty') throw new RefusedOperationError('Type a question.');
    const thinking = { ask_id: taken.askId, state: 'thinking' as const, answer: null, lines: [], entries: [] };
    if (!wait) return thinking;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<undefined>((resolve) => {
      timer = setTimeout(() => resolve(undefined), ASK_TIMEOUT_MS + 2_000);
    });
    const answer: KeptAnswer | undefined = await Promise.race([taken.answer, late]).finally(() => clearTimeout(timer));
    if (answer === undefined) return thinking;
    return {
      ask_id: answer.askId,
      state: answer.state,
      answer: answer.text,
      lines: answer.lines,
      entries: answer.entries,
    };
  },
};

export const SCREEN_OPERATIONS = [
  screenShowOperation,
  screenNoteAddOperation,
  screenNoteEditOperation,
  screenNotePinOperation,
  screenNoteDeleteOperation,
  screenPointHideOperation,
  screenPointPinOperation,
  screenAskOperation,
  screenLookupOperation,
] as const;
