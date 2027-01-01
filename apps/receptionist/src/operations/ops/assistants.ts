// Assistants (who) and roles (what) (PANT-3333, D108), on the CLI, the operator API and MCP alike (D27):
//
//   assistants.list    every assistant (stored, and each receptionist's own derived one) and the roles it holds
//   assistants.set     stores an assistant: the name callers hear, its manner, the character it wears (its look),
//                      its own voice and the name a meeting shows (PANT-3338), the same on every role it holds
//   assistants.remove  removes a stored assistant no role uses
//   assistants.face    how its face is drawn on the Talk page and the meeting camera: the still picture, 2D or
//                      3D (PANT-3429); a face its character has no files for is refused with the reason
//   roles.templates    the four ready-made roles
//   roles.show         each role's audience, default assistant, the others it allows and how it picks
//   roles.assign       sets one role's audience, default assistant, allowed list and pick: `one` (the default
//                      answers) or `mix` (picked by weight before the first word, the same person meeting the
//                      same assistant again unless the role varies it, PANT-3359). A change that puts one
//                      assistant on both sides of the wall (an outside role and an inside role) shows a warning
//                      and needs a person: at the terminal it is confirmed by typing yes (--yes does not apply);
//                      over the API and MCP it only creates a pending approval (D41). A role is not made
//                      inside while it has a phone number or serves guests on a text channel (PANT-3339).
//   assistants.compare per role and assistant: calls, score, outcomes, length and hang-ups, and whether there
//                      are enough calls to tell (PANT-3359)
//   numbers.assistant  the assistant the receptionist's line names for its calls (PANT-3337)
//   meetings.assistant the assistant one meeting's invitation names (PANT-3337)
//
// The line and meeting operations name one of the assistants the role allows; anything else is refused when
// stored, and the call checks it again. Nothing a caller or an invitation's text says sets either.
//
// Storing or removing an assistant and the templates need install authority: a token limited to some
// receptionists is refused (D10, D58). Such a token, like a browser session, reads only its own roles in
// assistants.list (and the assistants those roles hold, PANT-3379), roles.show and assistants.compare, and may only ask for roles.assign on its own roles: that
// waits as a pending approval and runs with install authority once a person approves it (PANT-3388). The role's
// walls do not move with any of this: knowledge, audience of each channel, permissions and memory stay the role's.
import { z } from 'zod';
import { publicReachRefusal } from '../../assistants/audience.js';
import { COMPARE_MIN_CALLS, compareAssistants } from '../../assistants/compare.js';
import { DEFAULT_FACE, drawnFace, FACES, type FaceOption, faceOptions } from '../../assistants/face.js';
import { writeMeetingAssistant } from '../../assistants/meeting.js';
import {
  ASSISTANT_CAPS,
  allowedAssistants,
  assistantNameField,
  assistantSlugField,
  characterIdField,
  meetingNameField,
  personalitySchema,
  ROLE_AUDIENCES,
  ROLE_TEMPLATES,
  type RoleMix,
  type RolePairing,
  wallCrossings,
  wallWarning,
} from '../../assistants/model.js';
import {
  AssistantsError,
  checkAllowed,
  checkPairing,
  readAssistants,
  readAssistantsIfAny,
  readFaces,
  removeAssistant,
  wornCharacter,
  writeAssistant,
  writeFace,
  writeLineAssistant,
  writePairing,
} from '../../assistants/store.js';
import { CharacterVoiceSchema } from '../../character/format.js';
import { untrusted } from '../../control/untrusted.js';
import type { HomePath } from '../../home/resolve.js';
import { byNumber, lines } from '../../phone/lines.js';
import { openReceptionistFile } from '../../store/receptionist-store.js';
import { parseSlug } from '../../store/slug.js';
import { ForbiddenOperationError, OperationError, RejectedApprovalError } from '../registry.js';
import { type ApprovalCheck, mayReach, type Operation, type OperationContext } from '../types.js';
import { slugField } from './fields.js';
import { assistantNames, faceNames, listed, nameInText, receptionistNames, voiceCompany } from './plain-words.js';
import { recordIdField } from './records.js';

export const ROLES_ASSIGN = 'roles.assign';

function requireInstallAuthority(ctx: OperationContext, operation: string): void {
  if (ctx.receptionists !== undefined) throw new ForbiddenOperationError(operation);
}

function refused(error: unknown): never {
  if (error instanceof AssistantsError) throw new OperationError(error.message);
  throw error;
}

const operatorText = untrusted(z.string(), { source: 'operator' });

const faceField = z.enum(FACES);
/** Each face and whether the worn character has the files for it; `reason` says why not. */
const faceOptionsOut = z.array(
  z.strictObject({ face: faceField, available: z.boolean(), reason: z.string().nullable() }),
);
const faceOptionsOf = (options: FaceOption[]) =>
  options.map((o) => ({ face: o.face, available: o.available, reason: o.reason ?? null }));

const assistantOut = z.strictObject({
  slug: z.string(),
  name: operatorText,
  tone: operatorText.nullable(),
  bio: operatorText.nullable(),
  /** The id of the library character it wears (PANT-3378); null wears none. */
  character: z.string().nullable(),
  /** Its own voice (PANT-3338); null speaks with the worn character's voice, or the role's speech settings. */
  voice: z
    .strictObject({
      provider: operatorText.nullable(),
      model: operatorText.nullable(),
      voice: operatorText.nullable(),
      instructions: operatorText.nullable(),
    })
    .nullable(),
  /** The name a meeting shows, as written; null shows its name followed by "(AI assistant)". */
  meeting_name: operatorText.nullable(),
  /** True for a receptionist's own name and character, before anything is stored for it. */
  derived: z.boolean(),
  /** How its face is drawn on the Talk page and the meeting camera (PANT-3429). */
  face: faceField,
  /** What is drawn now: the face, or its fallback when the character has no files for it. */
  face_drawn: faceField,
  faces: faceOptionsOut,
  /** The roles that use it by default or allow it. */
  roles: z.array(z.strictObject({ role: z.string(), audience: z.enum(ROLE_AUDIENCES), default: z.boolean() })),
});

const listInput = z.strictObject({});
const listOutput = z.strictObject({ assistants: z.array(assistantOut) });

export const assistantsListOperation: Operation<typeof listInput, typeof listOutput> = {
  name: 'assistants.list',
  description:
    "List this install's assistants: the name callers hear, the manner (tone and bio), the library character it wears (its look), its own voice, the name a meeting shows, whether it is a receptionist's own derived one, and which roles use it by default or allow it. A token limited to some receptionists sees only the assistants their roles hold, and only those roles. Names and manner come back under untrusted.",
  input: listInput,
  output: listOutput,
  surfaces: { cli: true, api: true, mcp: true },
  scopes: ['read'],
  mutates: false,
  async handler(ctx) {
    const read = await readAssistants(ctx.home);
    // A limited token reads no further than its own receptionists' roles (D10).
    const pairings = read.pairings.filter((p) => mayReach(ctx, p.role));
    const held = (slug: string) => pairings.some((p) => p.defaultAssistant === slug || p.allowed.includes(slug));
    const assistants = ctx.receptionists === undefined ? read.assistants : read.assistants.filter((a) => held(a.slug));
    const faces = await readFaces(ctx.home);
    return {
      assistants: assistants.map((a) => {
        const face = faces[a.slug] ?? DEFAULT_FACE;
        const options = faceOptions(wornCharacter(ctx.home, a));
        return {
          slug: a.slug,
          name: a.name,
          tone: a.personality.tone ?? null,
          bio: a.personality.bio ?? null,
          character: a.character,
          voice:
            a.voice === undefined
              ? null
              : {
                  provider: a.voice.provider ?? null,
                  model: a.voice.model ?? null,
                  voice: a.voice.voice ?? null,
                  instructions: a.voice.instructions ?? null,
                },
          meeting_name: a.meetingName ?? null,
          derived: a.derived,
          face,
          face_drawn: drawnFace(face, options),
          faces: faceOptionsOf(options),
          roles: pairings
            .filter((p) => p.defaultAssistant === a.slug || p.allowed.includes(a.slug))
            .map((p) => ({ role: p.role, audience: p.audience, default: p.defaultAssistant === a.slug })),
        };
      }),
    };
  },
};

const setInput = z.strictObject({
  assistant: assistantSlugField,
  name: assistantNameField,
  tone: personalitySchema.shape.tone,
  bio: personalitySchema.shape.bio,
  /** The id of a character in the install's library that it wears; absent wears none. */
  character: characterIdField.optional(),
  /** Its own voice, used on every role it holds (PANT-3338); absent fields keep the worn character's. */
  voice_provider: CharacterVoiceSchema.shape.provider,
  voice_model: CharacterVoiceSchema.shape.model,
  voice: CharacterVoiceSchema.shape.voice,
  voice_instructions: CharacterVoiceSchema.shape.instructions,
  /** The name a meeting shows, as written; absent shows its name followed by "(AI assistant)". */
  meeting_name: meetingNameField.optional(),
});
const changedOutput = z.strictObject({ slug: z.string(), status: z.enum(['stored', 'removed']) });

type SetInput = z.infer<typeof setInput>;

/** `Voice: Nova, from OpenAI`. */
function voiceLine({ voice, voice_provider }: SetInput): string[] {
  if (voice === undefined && voice_provider === undefined) return [];
  // Providers write some of their voices small (`alloy`); a name reads better with a capital.
  const name = voice === undefined ? 'its usual one' : nameInText(voice).replace(/^\p{Ll}/u, (c) => c.toUpperCase());
  return [`Voice: ${name}${voice_provider === undefined ? '' : `, from ${voiceCompany(voice_provider)}`}`];
}

/** Who it is and what changes about it: `Felix: new voice, manner and face`. */
async function setSummary(input: SetInput, check?: ApprovalCheck): Promise<string> {
  const name = nameInText(input.name);
  const { assistants } =
    check === undefined ? { assistants: [] } : await readAssistantsIfAny(check.home).catch(() => ({ assistants: [] }));
  const now = assistants.find((one) => one.slug === input.assistant);
  if (now === undefined) return `Create the assistant ${name}`;
  const parts: readonly (readonly [string, unknown, unknown])[] = [
    [
      'voice',
      [now.voice?.provider, now.voice?.model, now.voice?.voice, now.voice?.instructions],
      [input.voice_provider, input.voice_model, input.voice, input.voice_instructions],
    ],
    ['manner', [now.personality.tone, now.personality.bio], [input.tone, input.bio]],
    ['face', now.character ? [now.character] : [], input.character === undefined ? [] : [input.character]],
    ['name in meetings', [now.meetingName], [input.meeting_name]],
  ];
  const changed = parts.filter(([, before, after]) => JSON.stringify(before) !== JSON.stringify(after));
  const cleared = changed.filter(([, , after]) => (after as unknown[]).every((one) => one === undefined));
  const fresh = changed.filter((one) => !cleared.includes(one)).map(([what]) => what);
  const words = [
    ...(now.name === input.name ? [] : [`new name, it was ${nameInText(now.name)}`]),
    ...(fresh.length === 0 ? [] : [`new ${listed(fresh)}`]),
    ...(cleared.length === 0 ? [] : [`no ${listed(cleared.map(([what]) => what))} of its own any more`]),
  ];
  return `${name}: ${words.length === 0 ? 'nothing changes' : words.join('; ')}`;
}

export const assistantsSetOperation: Operation<typeof setInput, typeof changedOutput> = {
  name: 'assistants.set',
  description:
    "Store or replace one assistant: its slug, the name callers hear (at most 60 characters), an optional tone and bio, optionally the id of a library character it wears (its look on a meeting camera), optionally its own voice (speech provider, model, voice and speaking style) and the name a meeting shows. Voice, meeting name and look are the same on every role it holds. An assistant changes only who answers; what a role may know, say and do stays the role's. A receptionist's own assistant has its slug; storing that slug replaces its derived name. Requires terminal confirmation or approval.",
  input: setInput,
  output: changedOutput,
  surfaces: { cli: true, api: true, mcp: true },
  installWide: true,
  // A name, a manner and a voice are heard by callers, like a receptionist's own persona (D41): a person confirms them
  // at the terminal, and over the API and MCP they wait as an approval.
  class: 'approval_required',
  scopes: ['admin'],
  mutates: true,
  // Everything the assistant will be once stored, so whoever approves sees more than the part that was asked about.
  approvalSummary: setSummary,
  approvalDetails: async (input, check) => [
    `Name: ${nameInText(input.name)}`,
    `Face: ${input.character === undefined ? 'none' : (await faceNames(check))(input.character)}`,
    `Name in meetings: ${input.meeting_name === undefined ? `"${input.name} (AI assistant)"` : `"${input.meeting_name}"`}`,
    ...(input.tone === undefined ? [] : [`Manner: "${input.tone}"`]),
    ...(input.bio === undefined ? [] : [`About it: "${input.bio}"`]),
    ...voiceLine(input),
    ...(input.voice_model === undefined ? [] : [`Speech model: ${nameInText(input.voice_model)}`]),
    ...(input.voice_instructions === undefined ? [] : [`Way of speaking: "${input.voice_instructions}"`]),
  ],
  confirm: {
    required: () => true,
    describe: ({ assistant, name }) =>
      `Save the assistant ${nameInText(name)} (${assistant}): its name, manner, voice and face become exactly what you gave.`,
    scriptable: false,
  },
  async handler(ctx, input) {
    requireInstallAuthority(ctx, 'assistants.set');
    const voiceFields = {
      ...(input.voice_provider === undefined ? {} : { provider: input.voice_provider }),
      ...(input.voice_model === undefined ? {} : { model: input.voice_model }),
      ...(input.voice === undefined ? {} : { voice: input.voice }),
      ...(input.voice_instructions === undefined ? {} : { instructions: input.voice_instructions }),
    };
    const voice = Object.keys(voiceFields).length === 0 ? undefined : voiceFields;
    await writeAssistant(ctx.home, {
      slug: input.assistant,
      name: input.name,
      personality: {
        ...(input.tone === undefined ? {} : { tone: input.tone }),
        ...(input.bio === undefined ? {} : { bio: input.bio }),
      },
      character: input.character ?? null,
      ...(voice === undefined ? {} : { voice }),
      ...(input.meeting_name === undefined ? {} : { meetingName: input.meeting_name }),
    }).catch(refused);
    return { slug: input.assistant, status: 'stored' };
  },
};

const removeInput = z.strictObject({ assistant: assistantSlugField });

export const assistantsRemoveOperation: Operation<typeof removeInput, typeof changedOutput> = {
  name: 'assistants.remove',
  description:
    'Remove one stored assistant. Refused while any role uses it by default or allows it; pair those roles with another assistant first.',
  input: removeInput,
  output: changedOutput,
  surfaces: { cli: true, api: true, mcp: true },
  installWide: true,
  scopes: ['admin'],
  mutates: true,
  approvalSummary: async ({ assistant }, check) => `Remove the assistant ${(await assistantNames(check))(assistant)}`,
  confirm: { required: () => true, describe: ({ assistant }) => `Remove assistant ${assistant}.`, scriptable: true },
  async handler(ctx, { assistant }) {
    requireInstallAuthority(ctx, 'assistants.remove');
    await removeAssistant(ctx.home, assistant).catch(refused);
    return { slug: assistant, status: 'removed' };
  },
};

const faceInput = z.strictObject({ assistant: assistantSlugField, face: faceField });
const faceOutput = z.strictObject({
  slug: z.string(),
  face: faceField,
  face_drawn: faceField,
  faces: faceOptionsOut,
});

export const assistantsFaceOperation: Operation<typeof faceInput, typeof faceOutput> = {
  name: 'assistants.face',
  description:
    "Choose how one assistant's face is drawn on the Talk page and the meeting camera: picture (the still picture, the default), 2d (the character's layered 2D art, or in a meeting its picture face) or 3d (its 3D model). A face the character it wears has no files for is refused with the reason. A face that cannot be drawn during a call, or drops below the frame limit, falls back without holding up the call: 3d to 2d when there is 2D art, then to the picture. A token limited to some receptionists may set it only for an assistant whose roles are all its own.",
  input: faceInput,
  output: faceOutput,
  surfaces: { cli: true, api: true, mcp: true },
  scopes: ['write'],
  mutates: true,
  async handler(ctx, { assistant, face }) {
    if (ctx.receptionists !== undefined) {
      // The look is the same on every role it holds, so only a token that reaches all of them changes it (D10).
      const { pairings } = await readAssistants(ctx.home);
      const holders = pairings.filter((p) => allowedAssistants(p).includes(assistant)).map((p) => p.role);
      if (holders.length === 0 || !holders.every((role) => mayReach(ctx, role))) {
        throw new ForbiddenOperationError('assistants.face');
      }
    }
    const found = await writeFace(ctx.home, assistant, face).catch(refused);
    const options = faceOptions(wornCharacter(ctx.home, found));
    return { slug: assistant, face, face_drawn: drawnFace(face, options), faces: faceOptionsOf(options) };
  },
};

const templatesInput = z.strictObject({});
const templatesOutput = z.strictObject({
  templates: z.array(
    z.strictObject({
      id: z.string(),
      title: z.string(),
      audience: z.enum(ROLE_AUDIENCES),
      knowledge: z.string(),
      about: z.string(),
    }),
  ),
});

export const rolesTemplatesOperation: Operation<typeof templatesInput, typeof templatesOutput> = {
  name: 'roles.templates',
  description:
    'List the four ready-made roles: external receptionist (people outside, public information), general screener (people outside, base information only), sales (people outside, the background cleared for them) and internal assistant (the team only; may read information that must not leave).',
  input: templatesInput,
  output: templatesOutput,
  surfaces: { cli: true, api: true, mcp: true },
  installWide: true,
  scopes: ['read'],
  mutates: false,
  async handler(ctx) {
    requireInstallAuthority(ctx, 'roles.templates');
    return { templates: ROLE_TEMPLATES.map((t) => ({ ...t })) };
  },
};

const pairingOut = z.strictObject({
  role: z.string(),
  audience: z.enum(ROLE_AUDIENCES),
  default_assistant: z.string(),
  allowed: z.array(z.string()),
  /** True while nothing is stored: the receptionist's own assistant, locked to it, audience outside. */
  derived: z.boolean(),
  /** `one`: the default answers. `mix`: picked by weight for each call (PANT-3359). */
  pick: z.enum(['one', 'mix']),
  /** The mix: each assistant's weight, and whether a person meets the same one again. Null with `one`. */
  mix: z
    .strictObject({
      weights: z.record(z.string(), z.number().int()),
      keep_per_contact: z.boolean(),
      /** `call`: picked by chance for each call. `week`: each has its week, in turn (PANT-3532). */
      turn: z.enum(['call', 'week']),
    })
    .nullable(),
});

function pairingView(p: RolePairing): z.infer<typeof pairingOut> {
  return {
    role: p.role,
    audience: p.audience,
    default_assistant: p.defaultAssistant,
    allowed: p.allowed,
    derived: p.derived,
    pick: p.mix === undefined ? 'one' : 'mix',
    mix:
      p.mix === undefined
        ? null
        : { weights: p.mix.weights, keep_per_contact: p.mix.keepPerContact, turn: p.mix.turn ?? 'call' },
  };
}

const showInput = z.strictObject({});
const showOutput = z.strictObject({ roles: z.array(pairingOut) });

export const rolesShowOperation: Operation<typeof showInput, typeof showOutput> = {
  name: 'roles.show',
  description:
    'Show each role (receptionist) of this install with its audience (outside or inside), its default assistant and the other assistants it allows. A receptionist with nothing stored keeps its own name and character, locked to it.',
  input: showInput,
  output: showOutput,
  surfaces: { cli: true, api: true, mcp: true },
  scopes: ['read'],
  mutates: false,
  async handler(ctx) {
    const { pairings } = await readAssistants(ctx.home);
    return { roles: pairings.filter((p) => mayReach(ctx, p.role)).map(pairingView) };
  },
};

const pairInput = z.strictObject({
  /** The receptionist slug: the role. */
  role: assistantSlugField,
  audience: z.enum(ROLE_AUDIENCES),
  default_assistant: assistantSlugField,
  /** Other assistants this role allows; a pairing outside this list is refused at call time. */
  allowed: z.array(assistantSlugField).max(ASSISTANT_CAPS.allowed).default([]),
  /** `one` (default): the default assistant answers. `mix`: each call is given one of them by weight. */
  pick: z.enum(['one', 'mix']).default('one'),
  /**
   * With `mix`, each assistant's weight from 1 to 100; every one must be the default or allowed. Absent gives
   * the default and every allowed assistant the same weight.
   */
  weights: z.record(assistantSlugField, z.number().int().min(1).max(ASSISTANT_CAPS.weight)).optional(),
  /** With `mix`, whether a person meets the same assistant again (default true); false picks anew each call. */
  keep_per_contact: z.boolean().default(true),
  /** With `mix`: `call` picks for each call; `week` gives each its week in turn, as many weeks as its weight. */
  turn: z.enum(['call', 'week']).default('call'),
});
const pairOutput = z.strictObject({
  status: z.literal('stored'),
  role: pairingOut,
  /** Set when one of its assistants also answers on the other side of the wall. */
  warning: z.string().nullable(),
});

type PairInput = z.infer<typeof pairInput>;

function mixOf(input: PairInput): RoleMix | undefined {
  if (input.pick !== 'mix') return undefined;
  const everyone = [input.default_assistant, ...input.allowed.filter((a) => a !== input.default_assistant)];
  const weights = input.weights ?? Object.fromEntries(everyone.map((a) => [a, 1]));
  return { weights, keepPerContact: input.keep_per_contact, ...(input.turn === 'week' ? { turn: 'week' } : {}) };
}

function nextPairing(input: PairInput): Omit<RolePairing, 'derived'> {
  const mix = mixOf(input);
  return {
    role: input.role,
    audience: input.audience,
    defaultAssistant: input.default_assistant,
    allowed: input.allowed,
    ...(mix === undefined ? {} : { mix }),
  };
}

/** The assistants that would answer on both sides of the wall after this change. */
async function crossingsOf(home: HomePath, input: PairInput): Promise<string[]> {
  const next = nextPairing(input);
  const all = await checkPairing(home, next);
  return wallCrossings({ ...next, derived: false }, all);
}

/** Why the role cannot be made inside now: it can still be reached from outside (PANT-3339). Null otherwise. */
async function insideRefusal(ctx: OperationContext, input: PairInput): Promise<string | null> {
  if (input.audience !== 'inside') return null;
  const registered = await lines(ctx.home);
  const stored = await ctx.services.existingNumbers?.line(ctx.home, input.role);
  // The number in its settings may answer for another receptionist by now, or for nobody (PANT-3521).
  const own = stored?.e164 === undefined ? undefined : await byNumber(ctx.home, stored.e164);
  const line = {
    e164: registered.find((l) => l.target === input.role)?.number ?? (own === undefined ? stored?.e164 : undefined),
  };
  const channels = await ctx.services.channels?.list(ctx.home, input.role);
  const guestChannels =
    channels?.ok === true ? channels.channels.filter((c) => c.audience === 'guests').map((c) => c.adapter) : [];
  return publicReachRefusal(input.role, {
    ...(line?.e164 === undefined ? {} : { number: line.e164 }),
    guestChannels,
  });
}

function assignSummary(
  input: PairInput,
  roleName: (slug: string) => string = (slug) => slug,
  nameOf: (slug: string) => string = (slug) => slug,
): string {
  const others = (input.allowed ?? []).filter((a) => a !== input.default_assistant);
  const mix = input.pick === 'mix' ? mixOf(input) : undefined;
  const mixed =
    mix === undefined
      ? ''
      : ` They take turns by weight (${Object.entries(mix.weights)
          .map(([a, w]) => `${nameOf(a)} ${w}`)
          .join(
            ', ',
          )})${mix.turn === 'week' ? ', a week each in turn' : ''}, ${mix.keepPerContact ? 'the same person meets the same assistant again' : 'picked anew each call'}.`;
  return `Have ${nameOf(input.default_assistant)} answer for ${roleName(input.role)}, ${input.audience === 'inside' ? 'for your own people' : 'for people outside'}${others.length === 0 ? '' : `; ${listed(others.map(nameOf))} may answer there too`}.${mixed}`;
}

export const rolesAssignOperation: Operation<typeof pairInput, typeof pairOutput> = {
  name: ROLES_ASSIGN,
  description:
    "Set one role's audience (outside or inside), its default assistant, the other assistants it allows and how it picks: `one` (the default answers) or `mix` (each call is given one of them by weight, 1 to 100, before the first word; with keep_per_contact the same person meets the same assistant again; with turn week each has its week in turn). An assistant named by the line, invitation or desk rule still wins. The role's knowledge, rules and permissions are the same whoever answers. The role and assistant of a call are fixed by what brought it, never by what a caller says. A change that puts one assistant on both an outside and an inside role returns a warning and needs a person: confirmed at the terminal (--yes does not apply), and over the API and MCP only stored as a pending approval.",
  input: pairInput,
  output: pairOutput,
  surfaces: { cli: true, api: true, mcp: true },
  // A limited caller may ask for its own roles only; the handler still needs install authority.
  slugArg: 'role',
  scopes: ['admin'],
  mutates: true,
  approvalRequiredWhen: async (input, check) => {
    if (check === undefined) return true;
    return (await crossingsOf(check.home, pairInput.parse(input))).length > 0;
  },
  approvalRequiredWhenLabel: 'an assistant would hold both an outside and an inside role',
  approvalSummary: async (input, check) =>
    assignSummary(input, await receptionistNames(check, [input.role]), await assistantNames(check)),
  confirm: {
    required: () => true,
    describe: assignSummary,
    async preview(ctx, input) {
      const crossings = await crossingsOf(ctx.home, input).catch(() => []);
      return crossings.length === 0 ? '' : `Warning: ${wallWarning(input.role, crossings)}`;
    },
    scriptable: true,
  },
  async handler(ctx, input) {
    requireInstallAuthority(ctx, ROLES_ASSIGN);
    const crossings = await crossingsOf(ctx.home, input).catch(refused);
    const warning = crossings.length === 0 ? null : wallWarning(input.role, crossings);
    const byPerson = ctx.approvalId !== undefined || (ctx.via === 'cli' && ctx.confirmedVia === 'prompt');
    if (warning !== null && !byPerson) {
      if (ctx.via === 'cli') {
        throw new OperationError(
          `${warning} A person must confirm this in an interactive terminal; --yes does not apply.`,
        );
      }
      // Reached only if the approval gate was passed by: never store it from here.
      throw new ForbiddenOperationError(ROLES_ASSIGN);
    }
    const reach = await insideRefusal(ctx, input);
    if (reach !== null) {
      if (ctx.approvalId !== undefined) throw new RejectedApprovalError('invalid', reach);
      throw new OperationError(reach);
    }
    try {
      await writePairing(ctx.home, nextPairing(input));
    } catch (error) {
      if (error instanceof AssistantsError && ctx.approvalId !== undefined) {
        throw new RejectedApprovalError('invalid', error.message);
      }
      refused(error);
    }
    return {
      status: 'stored',
      role: pairingView({
        ...nextPairing(input),
        allowed: input.allowed.filter((a) => a !== input.default_assistant),
        derived: false,
      }),
      warning,
    };
  },
};

const compareInput = z.strictObject({
  /** One role (receptionist slug); absent compares every role. */
  role: assistantSlugField.optional(),
  /** Only calls that started at or after this time. */
  since: z.iso.datetime({ offset: true }).optional(),
  /** Only calls the role's mix picked for, so every assistant is measured on callers drawn the same way. */
  from_mix_only: z.boolean().default(false),
});
const compareOutput = z.strictObject({
  /** Below this many calls an assistant's numbers say too little. */
  min_calls: z.number().int(),
  roles: z.array(
    z.strictObject({
      role: z.string(),
      assistants: z.array(
        z.strictObject({
          assistant: z.string(),
          calls: z.number().int(),
          from_mix: z.number().int(),
          /** Average score of its scored calls, 0 to 100; null when none is scored. */
          score: z.number().int().nullable(),
          scored_calls: z.number().int(),
          outcomes: z.strictObject({
            forwarded: z.number().int(),
            message_taken: z.number().int(),
            ended: z.number().int(),
          }),
          average_seconds: z.number().int().nullable(),
          hang_ups: z.number().int(),
          enough_calls: z.boolean(),
        }),
      ),
      verdict: z.string(),
    }),
  ),
});

export const assistantsCompareOperation: Operation<typeof compareInput, typeof compareOutput> = {
  name: 'assistants.compare',
  description: `Compare how each assistant does on a role's calls: calls, average score (0 to 100) and how many are scored, outcomes (forwarded, message taken, ended), average length, hang-ups, and how many calls the mix picked for. Says when there are too few calls to tell (under 20 per assistant). from_mix_only keeps the calls the mix picked for.`,
  input: compareInput,
  output: compareOutput,
  surfaces: { cli: true, api: true, mcp: true },
  // Not slugArg: without a role it compares every role the caller may reach.
  scopes: ['read'],
  mutates: false,
  async handler(ctx, input) {
    const pairings = (await readAssistants(ctx.home)).pairings.filter((p) => mayReach(ctx, p.role));
    if (input.role !== undefined && !pairings.some((p) => p.role === input.role)) {
      throw new OperationError(`${input.role} is not a receptionist of this install.`);
    }
    const roles = [];
    for (const pairing of pairings) {
      if (input.role !== undefined && pairing.role !== input.role) continue;
      // Each role's calls are read from its own file only.
      const slug = parseSlug(pairing.role);
      if (!slug.ok) continue;
      const file = await openReceptionistFile(ctx.home, slug.slug);
      try {
        const compared = await compareAssistants(file.store, pairing.role, {
          ...(input.since === undefined ? {} : { since: new Date(input.since).toISOString() }),
          fromMixOnly: input.from_mix_only,
        });
        roles.push({
          role: compared.role,
          verdict: compared.verdict,
          assistants: compared.assistants.map((a) => ({
            assistant: a.assistant,
            calls: a.calls,
            from_mix: a.fromMix,
            score: a.score,
            scored_calls: a.scoredCalls,
            outcomes: {
              forwarded: a.outcomes.forwarded,
              message_taken: a.outcomes.messageTaken,
              ended: a.outcomes.ended,
            },
            average_seconds: a.averageSeconds,
            hang_ups: a.hangUps,
            enough_calls: a.enoughCalls,
          })),
        });
      } finally {
        await file.close();
      }
    }
    return { min_calls: COMPARE_MIN_CALLS, roles };
  },
};

/** Exactly one of `assistant` and `clear`: naming one, or going back to the role's default. */
const naming = {
  assistant: assistantSlugField.optional(),
  /** Back to the role's default assistant. */
  clear: z.boolean().optional(),
};
const oneOf = (input: { assistant?: string | undefined; clear?: boolean | undefined }) =>
  (input.assistant !== undefined) !== (input.clear === true);
const oneOfMessage = { message: 'pass either an assistant or clear, not both' };

const namedOutput = z.strictObject({
  receptionist: z.string(),
  /** The assistant named; null when the role's default answers. */
  assistant: z.string().nullable(),
});

const lineInput = z.strictObject({ slug: slugField, ...naming }).refine(oneOf, oneOfMessage);

export const numbersAssistantOperation: Operation<typeof lineInput, typeof namedOutput> = {
  name: 'numbers.assistant',
  description:
    "Name the assistant that answers calls on a receptionist's line (its number), or clear it so the role's default answers. Only an assistant the role allows can be named; the call checks it again, and nothing a caller says changes it.",
  input: lineInput,
  output: namedOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['admin'],
  mutates: true,
  confirm: {
    required: () => true,
    describe: ({ slug, assistant }) =>
      assistant === undefined
        ? `Have calls on ${slug}'s line answered by its default assistant.`
        : `Have calls on ${slug}'s line answered by assistant ${assistant}.`,
    scriptable: true,
  },
  async handler(ctx, { slug, assistant }) {
    await writeLineAssistant(ctx.home, slug, assistant ?? null).catch(refused);
    return { receptionist: slug, assistant: assistant ?? null };
  },
};

const meetingInput = z.strictObject({ slug: slugField, id: recordIdField, ...naming }).refine(oneOf, oneOfMessage);
const meetingOutput = namedOutput.extend({ id: z.string() });

export const meetingsAssistantOperation: Operation<typeof meetingInput, typeof meetingOutput> = {
  name: 'meetings.assistant',
  description:
    "Name the assistant that answers in one coming meeting of a receptionist, or clear it so the role's default answers. Only an assistant the role allows can be named; it is checked again when the meeting is joined, and nothing in the invitation's text or said in the meeting changes it.",
  input: meetingInput,
  output: meetingOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['admin'],
  mutates: true,
  confirm: {
    required: () => true,
    describe: ({ slug, id, assistant }) =>
      assistant === undefined
        ? `Have ${slug}'s default assistant answer in meeting ${id}.`
        : `Have assistant ${assistant} answer for ${slug} in meeting ${id}.`,
    scriptable: true,
  },
  async handler(ctx, { slug, id, assistant }) {
    if (assistant !== undefined) await checkAllowed(ctx.home, slug, assistant, 'a meeting').catch(refused);
    const file = await openReceptionistFile(ctx.home, slug);
    try {
      if (!(await writeMeetingAssistant(file.store, id, assistant ?? null))) {
        throw new OperationError(`${slug} has no meeting ${id}; copy the id from cardea meetings list ${slug}.`);
      }
    } finally {
      await file.close();
    }
    return { receptionist: slug, id, assistant: assistant ?? null };
  },
};

export const ASSISTANTS_OPERATIONS = [
  assistantsCompareOperation,
  assistantsListOperation,
  assistantsSetOperation,
  assistantsRemoveOperation,
  assistantsFaceOperation,
  rolesTemplatesOperation,
  rolesShowOperation,
  rolesAssignOperation,
  numbersAssistantOperation,
  meetingsAssistantOperation,
] as const;
