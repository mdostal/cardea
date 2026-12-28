// The talk operations (ui-talk-page): a local text conversation with a receptionist, held by the
// operator service on the same host as every channel. The operator plays the caller, so what they
// type is a party turn with no extra trust, and the replies are model text: they are published as
// events and returned only as marked untrusted data (D41). A forward is simulated, as on the console.
// `talk.voice` says only whether local voice runs and, when not, what it needs; the voice page's
// link carries a one-time token, so no operation ever returns it.
import { z } from 'zod';
import { triedAssistantInput, triedAssistantOf } from '../../assistants/tried.js';
import { VOICE_HEARD_BY, VOICE_MISSING } from '../../channels/local/types.js';
import { CharacterVoiceSchema } from '../../character/format.js';
import { untrusted } from '../../control/untrusted.js';
import { RefusedOperationError } from '../registry.js';
import { mayReach, type Operation, type OperationContext, type TalkOutcome, type TalkSessions } from '../types.js';
import { slugField } from './fields.js';
import { intakeNameField } from './intake-name.js';

const sessionIdField = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/, 'session_id is not a talk session id; use the one talk.start returned');

const callerLabelField = z.string().trim().max(80).optional();

/** The longest line the caller may type at once. */
export const TALK_TEXT_MAX = 2000;

const textField = z
  .string()
  .trim()
  .min(1, 'text is empty; type what the caller says')
  .max(TALK_TEXT_MAX, `text is longer than ${TALK_TEXT_MAX} characters; say it in shorter lines`);

const outcomeOutput = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('forwarded'),
    target_id: z.string(),
    /** The target's label from the receptionist's settings; null when the target is no longer set up. */
    target_label: z.string().nullable(),
    mode: z.enum(['cold', 'warm', 'simulated']),
    reached: z.enum(['yes', 'no', 'unknown']),
  }),
  z.strictObject({ kind: z.literal('message_taken'), message_id: z.string(), why: z.string() }),
  z.strictObject({ kind: z.literal('ended'), why: z.string() }),
]);

function outcomeOf({ outcome, targetLabel }: TalkOutcome): z.infer<typeof outcomeOutput> {
  switch (outcome.kind) {
    case 'forwarded':
      return {
        kind: 'forwarded',
        target_id: outcome.targetId,
        target_label: targetLabel ?? null,
        mode: outcome.mode,
        reached: outcome.reached,
      };
    case 'message_taken':
      return { kind: 'message_taken', message_id: outcome.messageId, why: outcome.why };
    case 'ended':
      return { kind: 'ended', why: outcome.why };
  }
}

function sessions(ctx: OperationContext): TalkSessions {
  const talk = ctx.services.talk;
  if (talk === undefined) {
    throw new RefusedOperationError(
      'Talk sessions run in the operator service; start it with `cardea start` and use the talk page, ' +
        'or talk in the terminal with `cardea talk <slug>`. `try.start` holds a test talk that stores nothing.',
    );
  }
  return talk;
}

/**
 * The sessions, for a call that names one by its id. A caller limited to some receptionists gets the
 * same answer for a conversation of another one as for an id that does not exist.
 */
function sessionsHolding(ctx: OperationContext, sessionId: string): TalkSessions {
  const talk = sessions(ctx);
  const slug = talk.slugOf(sessionId);
  if (ctx.receptionists !== undefined && (slug === undefined || !mayReach(ctx, slug))) {
    throw new RefusedOperationError('no open talk session with that id; start one with talk.start');
  }
  return talk;
}

const startInput = z.strictObject({
  slug: slugField,
  caller_label: callerLabelField,
  /** Holds the setup interview of this name in place of a call (PANT-3461). */
  interview: intakeNameField.optional(),
  /** Answers as this assistant without saving it (PANT-3532): the fields `assistants.set` stores, tried first. */
  trying: triedAssistantInput.optional(),
});
const startOutput = z.strictObject({
  session_id: z.string(),
  /** The receptionist's greeting, said before the first turn. */
  opening_line: untrusted(z.string(), { source: 'assistant' }).nullable(),
});

export const talkStartOperation: Operation<typeof startInput, typeof startOutput> = {
  name: 'talk.start',
  description:
    'Start a local text conversation with a receptionist, playing the caller, or hold a setup interview with it; at most two run per receptionist. `trying` answers as an assistant that is not saved: its name, manner and character, for this conversation only.',
  input: startInput,
  output: startOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  async handler(ctx, { slug, caller_label, interview, trying }) {
    const result = await sessions(ctx).start(ctx.home, {
      slug,
      callerLabel: caller_label || 'local',
      ...(interview === undefined ? {} : { interview }),
      ...(trying === undefined ? {} : { trying: triedAssistantOf(trying) }),
    });
    if (!result.ok) throw new RefusedOperationError(result.reason);
    return { session_id: result.sessionId, opening_line: result.openingLine ?? null };
  },
};

const sayInput = z.strictObject({ session_id: sessionIdField, text: textField });
const sayOutput = z.strictObject({
  session_id: z.string(),
  /** What the receptionist said in reply; model text. */
  replies: untrusted(z.array(z.string()), { source: 'assistant' }),
  /** Null while the conversation goes on. */
  outcome: outcomeOutput.nullable(),
});

export const talkSayOperation: Operation<typeof sayInput, typeof sayOutput> = {
  name: 'talk.say',
  description: 'Say one line as the caller in a local text conversation and get the receptionist reply.',
  input: sayInput,
  output: sayOutput,
  surfaces: { cli: true, api: true, mcp: true },
  scopes: ['write'],
  mutates: true,
  async handler(ctx, { session_id, text }) {
    const result = await sessionsHolding(ctx, session_id).say(ctx.home, { sessionId: session_id, text });
    if (!result.ok) throw new RefusedOperationError(result.reason);
    return { session_id, replies: result.replies, outcome: result.ended ? outcomeOf(result.ended) : null };
  },
};

const endInput = z.strictObject({ session_id: sessionIdField });
const endOutput = z.strictObject({ session_id: z.string(), outcome: outcomeOutput });

export const talkEndOperation: Operation<typeof endInput, typeof endOutput> = {
  name: 'talk.end',
  description: 'Hang up a local text conversation, or read how it ended.',
  input: endInput,
  output: endOutput,
  surfaces: { cli: true, api: true, mcp: true },
  scopes: ['write'],
  mutates: true,
  async handler(ctx, { session_id }) {
    const result = await sessionsHolding(ctx, session_id).end(ctx.home, { sessionId: session_id });
    if (!result.ok) throw new RefusedOperationError(result.reason);
    return { session_id, outcome: outcomeOf(result) };
  },
};

const voiceInput = z.strictObject({
  slug: slugField,
  /** Asks about a voice that is being tried (PANT-3532); absent, about the voice the receptionist answers with. */
  voice_provider: CharacterVoiceSchema.shape.provider,
  voice_model: CharacterVoiceSchema.shape.model,
  voice: CharacterVoiceSchema.shape.voice,
});
const voiceOutput = z.strictObject({
  /** True when the Talk page can talk to the receptionist by voice: its local voice runs, or it has a Google key. */
  configured: z.boolean(),
  /** Whose service hears the voice, so the page can say it. */
  heard_by: z.enum(VOICE_HEARD_BY).optional(),
  /** While it does not run, what it still needs: the voice runtime, a ready receptionist, the speech key, a start, or a key for the voice tried. */
  missing: z.enum(VOICE_MISSING).optional(),
});

export const talkVoiceOperation: Operation<typeof voiceInput, typeof voiceOutput> = {
  name: 'talk.voice',
  description:
    'Say whether the Talk page can talk to a receptionist by voice, and whose service hears it; never returns a link or a token.',
  input: voiceInput,
  output: voiceOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['read'],
  mutates: false,
  async handler(ctx, { slug, voice_provider, voice_model, voice: name }) {
    const voice =
      voice_provider === undefined && name === undefined
        ? undefined
        : {
            ...(voice_provider === undefined ? {} : { provider: voice_provider }),
            ...(voice_model === undefined ? {} : { model: voice_model }),
            ...(name === undefined ? {} : { voice: name }),
          };
    const talk = ctx.services.talk;
    if (talk === undefined) return { configured: false };
    if (await talk.voiceConfigured(ctx.home, slug, voice)) {
      const heardBy = await talk.voiceHeardBy?.(ctx.home, slug, voice);
      return { configured: true, ...(heardBy === undefined ? {} : { heard_by: heardBy }) };
    }
    // Voice works here, but not in the voice being tried.
    if (voice !== undefined && (await talk.voiceConfigured(ctx.home, slug)))
      return { configured: false, missing: 'this_voice' };
    const missing = await talk.voiceMissing?.(ctx.home, slug);
    return { configured: false, ...(missing === undefined ? {} : { missing }) };
  },
};
