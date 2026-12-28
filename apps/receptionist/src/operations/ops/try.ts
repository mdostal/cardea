// The try-it operations (PANT-3007): a short conversation with a receptionist to get the feel of how it sounds,
// held by the operator service. It runs on the receptionist's stored rules, model and knowledge with no memory, so
// nothing of a real caller is read or written, and nothing of it is stored. The operator plays the caller: what
// they type is a party turn with no extra trust, and the replies are model text, returned only as marked untrusted
// data (D41). A line about how it sounds ("fewer fillers", "shorter answers") changes the persona being tried; it is
// never stored here. `try.end` returns what was tried as the `settings.set` calls that would keep it: each is a
// protected key, so over the API and MCP each becomes a pending approval a person approves at the terminal.
import { z } from 'zod';
import { LocalTalkError } from '../../channels/local/adapter.js';
import { CHATTINESS } from '../../contracts/screening.js';
import { untrusted } from '../../control/untrusted.js';
import { TryError, type TrySessions } from '../../core/stored-try.js';
import type { TuningChange } from '../../tryit/tuning.js';
import { SUGGESTED_FIRST_LINE } from '../../wizard/steps/sound.js';
import { RefusedOperationError } from '../registry.js';
import { mayReach, type Operation, type OperationContext } from '../types.js';
import { slugField } from './fields.js';

const sessionIdField = z
  .string()
  .regex(/^try-[A-Za-z0-9-]{1,64}$/, 'session_id is not a try-it session id; use the one try.start returned');

/** The longest line the operator may type at once. */
export const TRY_TEXT_MAX = 2000;

const textField = z
  .string()
  .trim()
  .min(1, 'text is empty; type what the caller says, or how it should sound')
  .max(TRY_TEXT_MAX, `text is longer than ${TRY_TEXT_MAX} characters; say it in shorter lines`);

const soundOutput = z.strictObject({ fillers: z.boolean(), chattiness: z.enum(CHATTINESS) });

const changeOutput = z.strictObject({
  /** The setting, as `settings.set` names it. */
  setting: z.enum(['persona.fillers', 'chattiness']),
  value: z.string(),
  /** The terminal command that keeps it; over the API and MCP, `settings.set` with it is a pending approval. */
  command: z.string(),
});

export function sessions(ctx: OperationContext): TrySessions {
  const tried = ctx.services.tryIt;
  if (tried === undefined) {
    throw new RefusedOperationError(
      'Try-it sessions run in the operator service; start it with `cardea start`, ' +
        'or try a receptionist in the terminal with `cardea try <slug>`.',
    );
  }
  return tried;
}

/** A caller limited to some receptionists gets the same answer for another one's session as for no session. */
function sessionsHolding(ctx: OperationContext, sessionId: string): TrySessions {
  const tried = sessions(ctx);
  const slug = tried.slugOf(sessionId);
  if (ctx.receptionists !== undefined && (slug === undefined || !mayReach(ctx, slug))) {
    throw new RefusedOperationError('no open try-it session with that id; start one with try.start');
  }
  return tried;
}

/** A failure Cardea wrote, shown on every surface; any other error is the registry's to report. */
export async function refusing<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof TryError || error instanceof LocalTalkError) throw new RefusedOperationError(error.message);
    throw error;
  }
}

/** One change as the operations return it, with the terminal command that keeps it. */
const changeOf = (slug: string | undefined, change: TuningChange) => ({
  setting: change.key,
  value: change.value,
  command: `cardea settings set ${slug ?? '<slug>'} ${change.key} ${change.value}`,
});

const startInput = z.strictObject({ slug: slugField });
const startOutput = z.strictObject({
  session_id: z.string(),
  /** The receptionist's greeting; model or operator text, said before the first line. */
  opening_line: untrusted(z.string(), { source: 'assistant' }).nullable(),
  /** A first line to try, so the operator hears how it answers what it can do. */
  suggested_line: z.string(),
  /** How it sounds now. */
  sound: soundOutput,
});

export const tryStartOperation: Operation<typeof startInput, typeof startOutput> = {
  name: 'try.start',
  description:
    'Start a try-it conversation with a receptionist to get the feel of how it sounds: you play the caller, no memory is read or written and nothing is stored.',
  input: startInput,
  output: startOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  async handler(ctx, { slug }) {
    const started = await refusing(() => sessions(ctx).start(ctx.home, { slug }));
    return {
      session_id: started.sessionId,
      opening_line: started.openingLine ?? null,
      suggested_line: SUGGESTED_FIRST_LINE,
      sound: started.sound,
    };
  },
};

const sayInput = z.strictObject({ session_id: sessionIdField, text: textField });
const sayOutput = z.strictObject({
  session_id: z.string(),
  /** What the receptionist said in reply; model text. Empty when the line was about how it sounds. */
  replies: untrusted(z.array(z.string()), { source: 'assistant' }),
  /**
   * Set when the line was about how it sounds: what changed for the rest of this try, in words, and the greeting
   * of the conversation started again with it. Nothing is stored.
   */
  tuned: z
    .strictObject({
      changes: z.array(changeOutput),
      words: z.array(z.string()),
      opening_line: untrusted(z.string(), { source: 'assistant' }).nullable(),
    })
    .nullable(),
  /** Set when the line asked to change something only settings can, with how it is changed. */
  refused: z.string().nullable(),
  /** True once the conversation ended; the next line starts a new one. */
  ended: z.boolean(),
  sound: soundOutput,
});

export const trySayOperation: Operation<typeof sayInput, typeof sayOutput> = {
  name: 'try.say',
  description:
    'Say one line in a try-it conversation: as the caller, or about how it should sound ("fewer fillers", "more casual", "shorter answers"), which changes it for the rest of this try only.',
  input: sayInput,
  output: sayOutput,
  surfaces: { cli: true, api: true, mcp: true },
  scopes: ['write'],
  mutates: true,
  async handler(ctx, { session_id, text }) {
    const tried = sessionsHolding(ctx, session_id);
    const turn = await refusing(() => tried.say(ctx.home, { sessionId: session_id, text }));
    const slug = tried.slugOf(session_id);
    const base = { session_id, sound: turn.sound };
    if (turn.kind === 'refused') return { ...base, replies: [], tuned: null, refused: turn.reason, ended: false };
    if (turn.kind === 'tuned') {
      return {
        ...base,
        replies: [],
        tuned: {
          changes: turn.changes.map((change) => changeOf(slug, change)),
          words: turn.words,
          opening_line: turn.openingLine ?? null,
        },
        refused: null,
        ended: false,
      };
    }
    return { ...base, replies: turn.replies, tuned: null, refused: null, ended: turn.ended !== undefined };
  },
};

const endInput = z.strictObject({ session_id: sessionIdField });
const endOutput = z.strictObject({
  session_id: z.string(),
  /**
   * What was tried and differs from the settings, with the command that keeps each. Nothing was stored: each key is
   * protected, so a person confirms it at the terminal, and `settings.set` over the API or MCP is a pending approval.
   */
  to_keep: z.array(changeOutput),
});

export const tryEndOperation: Operation<typeof endInput, typeof endOutput> = {
  name: 'try.end',
  description:
    'End a try-it conversation. Returns what was tried and differs from the settings, with the command that keeps each; nothing is stored.',
  input: endInput,
  output: endOutput,
  surfaces: { cli: true, api: true, mcp: true },
  scopes: ['write'],
  mutates: true,
  async handler(ctx, { session_id }) {
    const tried = sessionsHolding(ctx, session_id);
    const slug = tried.slugOf(session_id);
    const { pending } = await refusing(() => tried.end(ctx.home, { sessionId: session_id }));
    return {
      session_id,
      to_keep: pending.map((change) => changeOf(slug, change)),
    };
  },
};
