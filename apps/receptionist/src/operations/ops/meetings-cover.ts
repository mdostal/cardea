// Cover for me (s19): what one meeting does when the operator is late to it.
//
// - `meetings.cover` gives one coming or running meeting its own mode (notes or cover) or N, the whole
//   minutes it waits for the operator, or puts either back on the role's (`unset`). Cover is refused for a
//   meeting whose role only takes notes (decision 1(a)): turning cover on for a role is the protected
//   setting `meetings.cover.mode` (D41), approved in the terminal. Notes is always allowed.
// - `meetings.cover.status` reads the mode and N of a role, or of one of its meetings, and where each
//   comes from. It holds no word of any meeting.
// - `meetings.cover.reply` answers the ask a covering meeting sends 2 minutes before it stands in
//   (s19-ask-first): start_now, wait_5 (5 more minutes, at most 3 times), notes_only or cancel. It is
//   the only way an answer comes in (G2): the CLI, API, MCP, the live view and a push all call it; text
//   written back to a notice is never read. It needs the running service, which holds the ask.
//   While it hosts, hand_back gives the meeting back to the operator (s19-hand-back); after that, carry_on
//   hosts again with no new opening. "Carry on" said in the room does nothing (decision 4 (a)).
// - `meetings.cover.say` tells a coming or running meeting ahead of time: late (start without asking once
//   somebody is there) or wait (notes only). A later word replaces an earlier one.
import { z } from 'zod';
import { COVER_REPLIES, COVER_SAYS } from '../../meetings/cover/ask.js';
import { COVER_AFTER_MINUTES, COVER_MODES } from '../../settings/schema.js';
import { RefusedOperationError } from '../registry.js';
import type { MeetingCoverView, Operation } from '../types.js';
import { slugField } from './fields.js';
import { meetingsOf } from './meetings.js';
import { changedBy } from './meetings-chat.js';
import { recordIdField } from './records.js';

const minutes = z
  .number({
    error: () =>
      `after_minutes must be a whole number from ${COVER_AFTER_MINUTES.min} to ${COVER_AFTER_MINUTES.max}, or unset`,
  })
  .int({
    error: () =>
      `after_minutes must be a whole number from ${COVER_AFTER_MINUTES.min} to ${COVER_AFTER_MINUTES.max}, or unset`,
  })
  .min(COVER_AFTER_MINUTES.min)
  .max(COVER_AFTER_MINUTES.max);

const coverInput = z
  .strictObject({
    slug: slugField,
    id: recordIdField,
    mode: z.enum([...COVER_MODES, 'unset']).optional(),
    after_minutes: z.union([minutes, z.literal('unset')]).optional(),
  })
  .refine(({ mode, after_minutes }) => mode !== undefined || after_minutes !== undefined, {
    message: 'Give a mode (notes, cover or unset), after_minutes, or both.',
  });

const source = z.enum(['role', 'meeting']);
const coverView = z.strictObject({
  id: z.string().optional(),
  mode: z.enum(COVER_MODES),
  mode_from: source,
  after_minutes: z.number().int(),
  after_minutes_from: source,
});

const coverOutput = z.strictObject({ cover: coverView, changed: z.boolean() });

const view = (cover: MeetingCoverView) => ({
  ...(cover.id === undefined ? {} : { id: cover.id }),
  mode: cover.mode,
  mode_from: cover.mode_from,
  after_minutes: cover.after_minutes,
  after_minutes_from: cover.after_minutes_from,
});

/** Gives one meeting its own cover mode or N, or puts it back on the role's. */
export const meetingsCoverOperation: Operation<typeof coverInput, typeof coverOutput> = {
  name: 'meetings.cover',
  description:
    "Set what one coming or running meeting does when you are late to it: notes (take notes only) or cover (stand in for you), and after_minutes, how many whole minutes (1 to 30) it waits for you first. unset puts either back on the role's meetings.cover settings. Cover is refused when the role only takes notes.",
  input: coverInput,
  output: coverOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  async handler(ctx, { slug, id, mode, after_minutes }) {
    const change = {
      id,
      ...(mode === undefined ? {} : { mode }),
      ...(after_minutes === undefined ? {} : { after_minutes }),
    };
    const result = await meetingsOf(ctx).cover(ctx.home, slug, change, changedBy(ctx));
    if (!result.ok) throw new RefusedOperationError(result.reason);
    return { cover: view(result.cover), changed: result.changed };
  },
};

const statusInput = z.strictObject({ slug: slugField, id: recordIdField.optional() });
const statusOutput = z.strictObject({ cover: coverView });

/** The cover mode and N of a role, or of one of its meetings, and where each comes from. */
export const meetingsCoverStatusOperation: Operation<typeof statusInput, typeof statusOutput> = {
  name: 'meetings.cover.status',
  description:
    "What a meeting does when you are late to it: the mode (notes or cover) and after_minutes it runs with, and whether each comes from the role's meetings.cover settings or the meeting's own. Without an id, the role's own values.",
  input: statusInput,
  output: statusOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['read'],
  mutates: false,
  async handler(ctx, { slug, id }) {
    const result = await meetingsOf(ctx).coverStatus(ctx.home, slug, id === undefined ? {} : { id });
    if (!result.ok) throw new RefusedOperationError(result.reason);
    return { cover: view(result.cover) };
  },
};

const replyInput = z.strictObject({ slug: slugField, id: recordIdField, answer: z.enum(COVER_REPLIES) });
/** What a reply leaves: where the ask stands, when it stands in if nothing changes, and the waits left. */
export const CoverReplyAnswerSchema = z.strictObject({
  id: z.string(),
  phase: z.enum(['waiting', 'asked', 'hosting', 'notes', 'left']),
  starts_at: z.iso.datetime(),
  waits_left: z.number().int().min(0).max(3),
});

/** Answers cover for me's ask in a running meeting. */
export const meetingsCoverReplyOperation: Operation<typeof replyInput, typeof CoverReplyAnswerSchema> = {
  name: 'meetings.cover.reply',
  description:
    'Answer the ask a meeting you are late for sends before it stands in for you: start_now (stand in now), wait_5 (wait 5 more minutes, at most 3 times), notes_only (only take notes) or cancel (say you cannot make it, then leave; the calendar is not changed). With no answer it stands in at the time it gave. While it stands in: hand_back (you are here; it finishes its sentence, says where things stand and goes back to notes). After a hand-back: carry_on (it hosts again, with no new opening).',
  input: replyInput,
  output: CoverReplyAnswerSchema,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  async handler(ctx, { slug, id, answer }) {
    const result = await meetingsOf(ctx).coverReply(ctx.home, slug, { id, answer }, changedBy(ctx));
    if (!result.ok) throw new RefusedOperationError(result.reason);
    return {
      id: result.id,
      phase: result.phase,
      starts_at: new Date(result.startsAtMs).toISOString(),
      waits_left: result.waitsLeft,
    };
  },
};

const sayInput = z.strictObject({ slug: slugField, id: recordIdField, say: z.enum(COVER_SAYS) });
export const CoverSayAnswerSchema = z.strictObject({
  id: z.string(),
  say: z.enum(COVER_SAYS),
  /** The meeting is running and its ask heard the word now; otherwise it reads it when it joins. */
  running: z.boolean(),
});

/** Tells a coming or running meeting ahead of time how its cover goes. */
export const meetingsCoverSayOperation: Operation<typeof sayInput, typeof CoverSayAnswerSchema> = {
  name: 'meetings.cover.say',
  description:
    'Tell a coming or running meeting how to cover for you, before or during it: late (you are running late: stand in without asking once somebody is there) or wait (only take notes). A later word replaces an earlier one.',
  input: sayInput,
  output: CoverSayAnswerSchema,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  async handler(ctx, { slug, id, say }) {
    const result = await meetingsOf(ctx).coverSay(ctx.home, slug, { id, say }, changedBy(ctx));
    if (!result.ok) throw new RefusedOperationError(result.reason);
    return { id: result.id, say: result.say, running: result.running };
  },
};

export const MEETINGS_COVER_OPERATIONS = [
  meetingsCoverOperation,
  meetingsCoverStatusOperation,
  meetingsCoverReplyOperation,
  meetingsCoverSayOperation,
] as const;
