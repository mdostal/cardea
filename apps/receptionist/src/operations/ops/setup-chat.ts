// Setting up a brand-new install by chatting (PANT-3394). These work with no receptionist and no running service:
//
//   setup.chat.start   opens the chat of this install, or the one already open
//   setup.chat.say     one line of the person; the reply and the draft it changed come back
//   setup.chat.show    the chat, the draft, what is still missing and what Create made
//   setup.chat.edit    changes one part of the draft by hand; needs no model
//   setup.chat.finish  Create: makes the assistants and receptionists of the draft, as the browser wizard does
//
// Words in the chat are data: they fill in the draft and change nothing else. The draft is shown back as marked
// text. Nothing is created before `finish`, and what needs a person there (a role for the team, an assistant on both
// sides of the wall, an assistant's manner) becomes a pending approval (D41). No key is ever taken here; without a
// model the answer names the one command that sets it.
import type { LlmErrorKind } from '@cardea/conversation';
import { z } from 'zod';
import { LocalTalkError } from '../../channels/local/adapter.js';
import { untrusted } from '../../control/untrusted.js';
import { allMade, createFromDraft, madeStates, takeOver } from '../../setup-chat/create.js';
import { DRAFT_CAPS, DRAFT_SOURCES, type DraftValue, missingFor, ROLE_KINDS } from '../../setup-chat/draft.js';
import { SetupChatError, type SetupChats } from '../../setup-chat/service.js';
import type { SetupChat } from '../../setup-chat/store.js';
import { ForbiddenOperationError, RefusedOperationError } from '../registry.js';
import { mayReach, type Operation, type OperationContext } from '../types.js';

/** The longest message of the person. */
export const SETUP_TEXT_MAX = 2000;

const chatId = z
  .string()
  .regex(/^setup-[0-9a-f]{18}$/, 'chat_id is not the id of a setup chat; leave it out for the open one')
  .optional();
const partId = z.string().regex(/^[ar]\d{1,4}$/, 'id is not a part of the draft; see setup.chat.show');

const yours = untrusted(z.string(), { source: 'operator' });
const value = z.strictObject({ value: yours, source: z.enum(DRAFT_SOURCES) }).nullable();

const chatOutput = z.strictObject({
  chat_id: z.string(),
  /** `done` once everything in the draft was made. */
  state: z.enum(['open', 'done', 'dropped']),
  /** The person stepped away: nothing is asked until they write again. */
  waiting: z.boolean(),
  /** What was said, in order: one of the two is set. */
  lines: z.array(
    z.strictObject({
      you: yours.nullable(),
      assistant: untrusted(z.string(), { source: 'assistant' }).nullable(),
    }),
  ),
  draft: z.strictObject({
    company: value,
    assistants: z.array(z.strictObject({ id: z.string(), name: value, manner: value, character: value })),
    roles: z.array(
      z.strictObject({
        id: z.string(),
        kind: z.enum(ROLE_KINDS).nullable(),
        kind_source: z.enum(DRAFT_SOURCES).nullable(),
        job: value,
        /** Ids of the assistants that may do it; the first normally does. */
        assistants: z.array(z.string()),
      }),
    ),
    /** What was asked for that this install does not do yet, in the person's words (PANT-3516). */
    later: z.array(yours),
  }),
  /** What Create still needs, in plain words; empty when it can run. */
  missing: z.array(z.string()),
  ready: z.boolean(),
  model: z.strictObject({
    ready: z.boolean(),
    provider: z.string().nullable(),
    name: z.string().nullable(),
    /** The one step that sets the model and its key, typed at the terminal. */
    command: z.string(),
    problem: z.string().nullable(),
  }),
  /** What Create made or asked for; `approve` is the command that lets a waiting one through. */
  made: z.array(
    z.strictObject({
      id: z.string(),
      what: z.enum(['assistant', 'role']),
      slug: z.string(),
      state: z.enum(['made', 'partly', 'waiting', 'not_made']),
      approve: z.string().nullable(),
    }),
  ),
});
type ChatOutput = z.infer<typeof chatOutput>;

function chatsOf(ctx: OperationContext): SetupChats {
  const chats = ctx.services.setupChat;
  if (chats === undefined) throw new RefusedOperationError('This build has no setup chat.');
  return chats;
}

/** The setup chat is about the whole install: a caller limited to some of its receptionists has no part in it. */
async function requireWholeInstall(ctx: OperationContext, operation: string, chat?: SetupChat): Promise<void> {
  if (ctx.receptionists === undefined) return;
  const own = new Set(
    Object.values(chat?.made ?? {})
      .filter((item) => item.by !== undefined && item.by === ctx.tokenId)
      .map((item) => item.slug),
  );
  const rows = await ctx.services.listReceptionists(ctx.home);
  if (rows.some((row) => !mayReach(ctx, row.slug) && !own.has(row.slug))) throw new ForbiddenOperationError(operation);
}

/** A failure Cardea wrote is shown on every surface; any other is the registry's to report. */
async function refusing<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof SetupChatError || error instanceof LocalTalkError) {
      throw new RefusedOperationError(error.message);
    }
    throw error;
  }
}

const shown = (given: DraftValue | undefined): z.infer<typeof value> => given ?? null;

async function view(ctx: OperationContext, chat: SetupChat, failed?: LlmErrorKind): Promise<ChatOutput> {
  const [model, states] = await Promise.all([chatsOf(ctx).model(ctx.home, failed), madeStates(ctx, chat)]);
  const missing = missingFor(chat.draft);
  return {
    chat_id: chat.id,
    state: chat.state === 'open' && allMade(chat.draft, states) ? 'done' : chat.state,
    waiting: chat.waiting,
    lines: chat.lines.map((line) => ({
      you: line.who === 'you' ? line.text : null,
      assistant: line.who === 'assistant' ? line.text : null,
    })),
    draft: {
      company: shown(chat.draft.company),
      assistants: chat.draft.assistants.map((one) => ({
        id: one.id,
        name: shown(one.name),
        manner: shown(one.manner),
        character: shown(one.character),
      })),
      roles: chat.draft.roles.map((role) => ({
        id: role.id,
        kind: role.kind?.value ?? null,
        kind_source: role.kind?.source ?? null,
        job: shown(role.job),
        assistants: [...role.assistants],
      })),
      later: [...(chat.draft.later ?? [])],
    },
    missing,
    ready: missing.length === 0,
    model: {
      ready: model.ready,
      provider: model.provider ?? null,
      name: model.model ?? null,
      command: model.command,
      problem: model.problem ?? null,
    },
    made: states.map((state) => ({
      id: state.id,
      what: state.what,
      slug: state.slug,
      state: state.state,
      approve: state.approval === undefined ? null : `cardea approve ${state.approval}`,
    })),
  };
}

const everywhere = { cli: true, api: true, mcp: true } as const;

const startInput = z.strictObject({ fresh: z.boolean().default(false) });
export const setupChatStartOperation: Operation<typeof startInput, typeof chatOutput> = {
  name: 'setup.chat.start',
  description:
    'Start setting up this install by chatting, or open the setup chat already open; it works before there is any receptionist. With fresh it starts over. Nothing is created until setup.chat.finish.',
  input: startInput,
  output: chatOutput,
  surfaces: everywhere,
  scopes: ['write'],
  mutates: true,
  async handler(ctx, { fresh }) {
    return refusing(async () => {
      const chats = chatsOf(ctx);
      const open = fresh ? undefined : await chats.get(ctx.home, undefined).catch(() => undefined);
      await requireWholeInstall(ctx, 'setup.chat.start', open);
      // One whose parts were all approved at the terminal meanwhile is over: the next one starts empty.
      const over = open !== undefined && allMade(open.draft, await madeStates(ctx, open));
      return view(ctx, await takeOver(ctx, await chats.start(ctx.home, { fresh: fresh || over })));
    });
  },
};

const sayInput = z.strictObject({
  chat_id: chatId,
  text: z
    .string()
    .trim()
    .min(1, 'text is empty; write what you want')
    .max(SETUP_TEXT_MAX, `text is longer than ${SETUP_TEXT_MAX} characters; say it in shorter messages`),
});
export const setupChatSayOperation: Operation<typeof sayInput, typeof chatOutput> = {
  name: 'setup.chat.say',
  description:
    'Say one line in the setup chat, in your own words. The reply and the draft it changed come back. The words only fill in the draft; passwords and keys are taken out and not kept.',
  input: sayInput,
  output: chatOutput,
  surfaces: everywhere,
  scopes: ['write'],
  mutates: true,
  async handler(ctx, { chat_id, text }) {
    return refusing(async () => {
      const chats = chatsOf(ctx);
      await requireWholeInstall(ctx, 'setup.chat.say', await chats.get(ctx.home, chat_id));
      const { chat, failed } = await chats.say(ctx.home, { id: chat_id, text });
      return view(ctx, chat, failed);
    });
  },
};

const showInput = z.strictObject({ chat_id: chatId });
export const setupChatShowOperation: Operation<typeof showInput, typeof chatOutput> = {
  name: 'setup.chat.show',
  description:
    'Show the setup chat: what was said, the draft of assistants and roles, what is still missing, whether a model is set, and what was created or waits for approval.',
  input: showInput,
  output: chatOutput,
  surfaces: everywhere,
  scopes: ['read'],
  mutates: false,
  async handler(ctx, { chat_id }) {
    return refusing(async () => {
      const chat = await chatsOf(ctx).get(ctx.home, chat_id);
      await requireWholeInstall(ctx, 'setup.chat.show', chat);
      return view(ctx, chat);
    });
  },
};

const typed = (max: number) => z.string().trim().max(max, `at most ${max} characters`).optional();
const editInput = z.strictObject({
  chat_id: chatId,
  what: z.enum(['company', 'assistant', 'role']),
  /** The part to change, from setup.chat.show; left out, a new assistant or role is added. */
  id: partId.optional(),
  remove: z.boolean().default(false),
  /** The name of the company or the assistant. */
  name: typed(DRAFT_CAPS.name),
  manner: typed(DRAFT_CAPS.manner),
  character: typed(DRAFT_CAPS.character),
  kind: z.enum(ROLE_KINDS).optional(),
  job: typed(DRAFT_CAPS.job),
  /** Ids or names of the assistants that may do the role; the first normally does. */
  assistants: z.array(z.string().trim().min(1).max(DRAFT_CAPS.name)).max(DRAFT_CAPS.assistants).optional(),
});
export const setupChatEditOperation: Operation<typeof editInput, typeof chatOutput> = {
  name: 'setup.chat.edit',
  description:
    'Change the setup draft by hand: the company, one assistant (name, manner, character) or one role (kind, job, who may do it). Without an id a new one is added; with remove it is taken out. Needs no model.',
  input: editInput,
  output: chatOutput,
  surfaces: everywhere,
  scopes: ['write'],
  mutates: true,
  async handler(ctx, { chat_id, what, id, remove, name, manner, character, kind, job, assistants }) {
    return refusing(async () => {
      const chats = chatsOf(ctx);
      const chat = await chats.get(ctx.home, chat_id);
      await requireWholeInstall(ctx, 'setup.chat.edit', chat);
      if (id !== undefined && id.startsWith('a') !== (what === 'assistant')) {
        throw new RefusedOperationError(`${id} is not ${what === 'assistant' ? 'an assistant' : `a ${what}`}.`);
      }
      const change = {
        what,
        ...(id === undefined ? {} : { id }),
        ...(name === undefined ? {} : { name }),
        ...(manner === undefined ? {} : { manner }),
        ...(character === undefined ? {} : { character }),
        ...(kind === undefined ? {} : { kind }),
        ...(job === undefined ? {} : { job }),
        ...(assistants === undefined ? {} : { assistants }),
      };
      const frozen = new Set((await madeStates(ctx, chat)).filter((m) => m.state !== 'not_made').map((m) => m.id));
      return view(ctx, await chats.edit(ctx.home, { id: chat_id, change, remove, frozen }));
    });
  },
};

const finishInput = z.strictObject({ chat_id: chatId });
export const setupChatFinishOperation: Operation<typeof finishInput, typeof chatOutput> = {
  name: 'setup.chat.finish',
  description:
    'Create the assistants and receptionists of the setup draft, as the browser setup does. Roles for people outside are made at once; a role for the team, an assistant on both sides of the wall and the manner of an assistant wait for approval at the terminal. Answering callers stays off. Run it again after an approval to add what is left.',
  input: finishInput,
  output: chatOutput,
  surfaces: everywhere,
  scopes: ['write'],
  mutates: true,
  async handler(ctx, { chat_id }) {
    return refusing(async () => {
      const chats = chatsOf(ctx);
      const chat = await chats.get(ctx.home, chat_id);
      await requireWholeInstall(ctx, 'setup.chat.finish', chat);
      if (chat.state === 'dropped') throw new RefusedOperationError('That setup chat was left. Open the current one.');
      if (chat.state === 'done') return view(ctx, chat);
      return view(ctx, await createFromDraft(ctx, chats, chat));
    });
  },
};

export const SETUP_CHAT_OPERATIONS = [
  setupChatStartOperation,
  setupChatSayOperation,
  setupChatShowOperation,
  setupChatEditOperation,
  setupChatFinishOperation,
] as const;
