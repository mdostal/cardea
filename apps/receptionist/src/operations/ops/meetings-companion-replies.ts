// The operator answers the internal assistant privately (s18-operator-replies): the same replies as the live view
// and the verified Slack DM, on the CLI, the API and MCP. Each needs the running service, which holds the meeting.
//
// - `meetings.companion.reply` sends a ready word: stay_quiet (nothing more is noted or said in that meeting,
//   enforced in code), more or less (the limits move within their range), useful or not_useful (counted for
//   scoring, D106).
// - `meetings.companion.reply.ask` asks the outside step to ask the room about a topic; `.say` has one line said
//   word for word under the rules of `calls.live.say`. Neither is an MCP tool (src/control/exclusions.ts): words in
//   the room are the operator's, never an AI client's.
//
// A reply never changes rules, permissions, knowledge levels or the protected settings; one that asks to is
// refused and nothing changes. No output and no audit row repeats a reply's text.
import { z } from 'zod';
import { COMPANION_REPLIES } from '../../events/types.js';
import type { CompanionReplyInput } from '../../meetings/companion/replies.js';
import type { Slug } from '../../store/slug.js';
import { RefusedOperationError } from '../registry.js';
import type {
  MeetingCompanionReplyResult,
  MeetingCompanionRoomLineResult,
  Operation,
  OperationContext,
} from '../types.js';
import { slugField } from './fields.js';
import { meetingsOf } from './meetings.js';
import { changedBy } from './meetings-chat.js';
import { recordIdField } from './records.js';

const READY = ['stay_quiet', 'more', 'less', 'useful', 'not_useful', 'read', 'decline'] as const;

/** What the running service answers for a reply, read back by a process that forwarded it. */
export const CompanionReplyAnswerSchema = z.strictObject({
  id: z.string(),
  reply: z.enum(COMPANION_REPLIES),
  quiet: z.boolean(),
  notes_per_call: z.number().int().nonnegative().optional(),
  gap_seconds: z.number().int().nonnegative().optional(),
  held: z.boolean().optional(),
  message: z.string(),
});

const answered = (result: MeetingCompanionReplyResult): z.infer<typeof CompanionReplyAnswerSchema> => {
  if (!result.ok) throw new RefusedOperationError(result.reason);
  return {
    id: result.id,
    reply: result.reply,
    quiet: result.quiet,
    ...(result.notesPerCall === undefined ? {} : { notes_per_call: result.notesPerCall }),
    ...(result.gapSeconds === undefined ? {} : { gap_seconds: result.gapSeconds }),
    ...(result.held === undefined ? {} : { held: result.held }),
    message: result.message,
  };
};

const replying = async (ctx: OperationContext, slug: Slug, id: string, reply: CompanionReplyInput) => {
  // A reply is the operator's own word at the moment; no confirmation is carried with it.
  const { typedConfirmation: _none, ...by } = changedBy(ctx);
  return answered(await meetingsOf(ctx).companionReply(ctx.home, slug, { id, ...reply }, by));
};

const replyInput = z.strictObject({ slug: slugField, id: recordIdField, reply: z.enum(READY) });

/** One ready word to the internal assistant sitting in a meeting. */
export const meetingsCompanionReplyOperation: Operation<typeof replyInput, typeof CompanionReplyAnswerSchema> = {
  name: 'meetings.companion.reply',
  description:
    'Answer the internal assistant sitting in a meeting with you: stay_quiet (no more notes and nothing said in the room for the rest of that meeting), more or less (more or fewer notes, within the set range), useful or not_useful (counted for scoring), read (latest note), decline (pending room line). It needs the running service. A reply never changes rules, permissions, knowledge levels or settings.',
  input: replyInput,
  output: CompanionReplyAnswerSchema,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  handler: (ctx, { slug, id, reply }) => replying(ctx, slug, id, { reply }),
};

const askInput = z.strictObject({
  slug: slugField,
  id: recordIdField,
  // The limit an operator is told about (200 characters) is checked with the ask.
  topic: z.string().min(1).max(10_000),
});

/** Asks the outside step to ask the room about a topic. */
export const meetingsCompanionReplyAskOperation: Operation<typeof askInput, typeof CompanionReplyAnswerSchema> = {
  name: 'meetings.companion.reply.ask',
  description:
    'Ask the internal assistant sitting in a meeting with you to ask the room about a topic; it writes its own line from it, within its limits. Until it may speak in the room the ask is held. It needs the running service.',
  input: askInput,
  output: CompanionReplyAnswerSchema,
  surfaces: { cli: true, api: true, mcp: false },
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  handler: (ctx, { slug, id, topic }) => replying(ctx, slug, id, { reply: 'ask_about', topic }),
};

const sayInput = z.strictObject({
  slug: slugField,
  id: recordIdField,
  // The limit an operator is told about (500 characters) is checked with the line, with its own message.
  line: z.string().max(10_000),
});

/** Has one line said in the room, word for word. */
export const meetingsCompanionReplySayOperation: Operation<typeof sayInput, typeof CompanionReplyAnswerSchema> = {
  name: 'meetings.companion.reply.say',
  description:
    'Have the internal assistant sitting in a meeting with you say one line in the room now, word for word, under the rules of calls live say: at most 500 characters, nothing that looks like a key, one line every 2 seconds. It needs the running service.',
  input: sayInput,
  output: CompanionReplyAnswerSchema,
  surfaces: { cli: true, api: true, mcp: false },
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  handler: (ctx, { slug, id, line }) => replying(ctx, slug, id, { reply: 'say', line }),
};

/** What the running service answers for a yes to a room line, read back by a process that forwarded it. */
export const CompanionRoomLineAnswerSchema = z.strictObject({ id: z.string(), line_id: z.string() });

const approveInput = z.strictObject({
  slug: slugField,
  id: recordIdField,
  line_id: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/),
});

/**
 * The operator's yes to a room line waiting in a meeting (s18-speak-up, proposed D127): with the role's room voice on
 * ask, a line the outside step wrote goes to the operator's private destinations first and is said in the next pause
 * only after this, within a minute. Not an MCP tool (src/control/exclusions.ts), like `meetings.intro.approve`.
 */
export const meetingsCompanionRoomLineApproveOperation: Operation<
  typeof approveInput,
  typeof CompanionRoomLineAnswerSchema
> = {
  name: 'meetings.companion.room_line.approve',
  description:
    'Say yes to a line the internal assistant wants to say or post in a meeting you are in: it is said in the next pause, once, within the role limits. Without a yes within a minute the line is dropped. It needs the running service.',
  input: approveInput,
  output: CompanionRoomLineAnswerSchema,
  surfaces: { cli: true, api: true, mcp: false },
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  async handler(ctx, { slug, id, line_id: lineId }) {
    // The yes is the operator's own word at the moment; no confirmation is carried with it.
    const { typedConfirmation: _none, ...by } = changedBy(ctx);
    const result: MeetingCompanionRoomLineResult = await meetingsOf(ctx).companionRoomLineApprove(
      ctx.home,
      slug,
      { id, lineId },
      by,
    );
    if (!result.ok) throw new RefusedOperationError(result.reason);
    return { id: result.id, line_id: result.lineId };
  },
};

export const MEETINGS_COMPANION_REPLY_OPERATIONS = [
  meetingsCompanionReplyOperation,
  meetingsCompanionReplyAskOperation,
  meetingsCompanionReplySayOperation,
  meetingsCompanionRoomLineApproveOperation,
] as const;
