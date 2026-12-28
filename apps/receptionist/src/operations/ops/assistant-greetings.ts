// The greetings of an assistant (PANT-3657), on the CLI, the operator API and MCP alike (D27):
//
//   assistants.greetings.show     the list as it is stored: each line with its kind and switch, the kinds that are off
//   assistants.greetings.set      stores the whole list in one approval; no other operation writes it
//   assistants.greetings.suggest  drafts lines in the assistant's manner; stores nothing
//
// Callers hear these lines, so storing them is a protected change (D41). The role decides which question is asked.
import { LlmError } from '@cardea/conversation';
import { z } from 'zod';
import {
  GREETING_KINDS,
  GREETING_USES,
  type GreetingKind,
  type GreetingUse,
  type Greetings,
  greetingLinesSchema,
  greetingProblem,
  greetingsProblem,
  greetingsSchema,
} from '../../assistants/greetings.js';
import { type Assistant, allowedAssistants, assistantSlugField } from '../../assistants/model.js';
import {
  AssistantsError,
  readAssistantsIfAny,
  readGreetings,
  wornCharacter,
  writeGreetings,
} from '../../assistants/store.js';
import { hasManner, suggestGreetings } from '../../assistants/suggest-greetings.js';
import { personaOfCharacter } from '../../character/library.js';
import { untrusted } from '../../control/untrusted.js';
import type { Slug } from '../../store/slug.js';
import { ForbiddenOperationError, RefusedOperationError } from '../registry.js';
import { mayReach, type Operation, type OperationContext } from '../types.js';
import { slugField } from './fields.js';
import { assistantNames, listed, nameInText } from './plain-words.js';

export const GREETING_KIND_WORDS: Readonly<Record<GreetingKind, string>> = {
  hello: 'Hello',
  extra: 'Extra line',
  asks_who: 'Asks who is calling',
  offers_help: 'Offers help',
};

/** Where a line is said, in the words the approval shows (PANT-3754). */
export const GREETING_USE_WORDS: Readonly<Record<GreetingUse, string>> = {
  phone: 'on the phone',
  meeting: 'in meetings',
  both: 'on the phone and in meetings',
};

const kindField = z.enum(GREETING_KINDS);
const noAssistant = (slug: string) => `There is no assistant ${slug}.`;

/** The assistant and the roles this caller may reach that use it, the default ones first. */
async function reached(ctx: OperationContext, slug: string): Promise<{ assistant: Assistant; roles: Slug[] }> {
  const { assistants, pairings } = await readAssistantsIfAny(ctx.home);
  const assistant = assistants.find((one) => one.slug === slug);
  const holders = pairings.filter((p) => mayReach(ctx, p.role) && allowedAssistants(p).includes(slug));
  // A limited token is told no more of an assistant outside its own roles than of one that is not there (D10).
  if (assistant === undefined || (ctx.receptionists !== undefined && holders.length === 0))
    throw new RefusedOperationError(noAssistant(slug));
  const first = (p: (typeof holders)[number]) => (p.defaultAssistant === slug ? 0 : 1);
  return { assistant, roles: holders.sort((a, b) => first(a) - first(b)).map((p) => slugField.parse(p.role)) };
}

const showInput = z.strictObject({ assistant: assistantSlugField });
const showOutput = z.strictObject({
  assistant: z.string(),
  lines: z.array(
    z.strictObject({
      kind: kindField,
      text: untrusted(z.string(), { source: 'operator' }),
      on: z.boolean(),
      /** Where it is said: phone, meeting or both. */
      use: z.enum(GREETING_USES),
      /** Why the line is never said although it is on, or null. */
      problem: z.string().nullable(),
    }),
  ),
  /** The kinds that are switched off as a whole. */
  off: z.array(kindField),
});

export const assistantsGreetingsShowOperation: Operation<typeof showInput, typeof showOutput> = {
  name: 'assistants.greetings.show',
  description:
    "Show the greetings of one assistant: each line with its kind (hello, extra, asks_who, offers_help), whether it is on, where it is said (use: phone, meeting or both), and the kinds that are switched off. With several on, a caller hears a different greeting each time. With no hello on for the phone, the receptionist's usual opening line is said; with none for meetings, the meeting's own opening line. The lines come back under untrusted.",
  input: showInput,
  output: showOutput,
  surfaces: { cli: true, api: true, mcp: true },
  scopes: ['read'],
  mutates: false,
  async handler(ctx, { assistant }) {
    await reached(ctx, assistant);
    const { greetings } = await readGreetings(ctx.home, assistant);
    return {
      assistant,
      lines: (greetings?.lines ?? []).map((line) => ({ ...line, problem: greetingProblem(line.kind, line.text) })),
      off: [...(greetings?.off ?? [])],
    };
  },
};

const setInput = z.strictObject({
  assistant: assistantSlugField,
  /** The whole list; a line that is left out is gone. */
  lines: greetingLinesSchema.default([]),
  off: greetingsSchema.shape.off.default([]),
});
const setOutput = z.strictObject({ slug: z.string(), status: z.enum(['stored', 'removed']) });
type SetInput = z.infer<typeof setInput>;

const count = (n: number) => `${n} ${n === 1 ? 'line' : 'lines'}`;
const isOff = ({ off }: Pick<Greetings, 'off'>, line: Greetings['lines'][number]) =>
  !line.on || off.includes(line.kind);

function setSummary(name: string, input: SetInput): string {
  if (input.lines.length === 0) return `${name}: no greetings of its own, the usual first words are said`;
  const off = input.lines.filter((line) => isOff(input, line)).length;
  return `${name}: new greetings, ${count(input.lines.length)}${off === 0 ? '' : `, ${off} of them switched off`}`;
}

export const assistantsGreetingsSetOperation: Operation<typeof setInput, typeof setOutput> = {
  name: 'assistants.greetings.set',
  description:
    'Store the whole list of greetings of one assistant; a line that is left out is removed, and no lines at all brings back the usual opening line. Each line has a kind: hello (must contain {name}), extra (a remark after it), asks_who (used by roles for people outside) or offers_help (used by roles for the team), at most 220 characters and 12 lines of a kind. Each line has a use: phone (the default), meeting or both; a meeting with no meeting hello says the meeting opening line. A line with on: false, or of a kind in off, is kept and never said. No line may say it is an assistant, an AI, a machine or a person, or promise anything. Requires terminal confirmation or approval.',
  input: setInput,
  output: setOutput,
  surfaces: { cli: true, api: true, mcp: true },
  installWide: true,
  class: 'approval_required',
  scopes: ['admin'],
  mutates: true,
  refuse: ({ lines }) => greetingsProblem(lines),
  approvalSummary: async (input, check) => setSummary((await assistantNames(check))(input.assistant), input),
  approvalDetails: async (input, check) => {
    const { greetings } = await readGreetings(check.home, input.assistant).catch(() => ({ greetings: undefined }));
    const same = (line: Greetings['lines'][number]) => (one: Greetings['lines'][number]) =>
      one.kind === line.kind && one.text === line.text;
    const gone = (greetings?.lines ?? []).filter((line) => !input.lines.some(same(line)));
    return [
      ...input.lines.map(
        (line) =>
          `${GREETING_KIND_WORDS[line.kind]}, ${GREETING_USE_WORDS[line.use]}${isOff(input, line) ? ' (switched off)' : ''}: "${line.text}"`,
      ),
      ...(input.off.length === 0
        ? []
        : [`Never said: every line under ${listed(input.off.map((kind) => GREETING_KIND_WORDS[kind]))}`]),
      ...gone.map((line) => `Taken out: "${line.text}"`),
    ];
  },
  precheck: async ({ home }, { assistant }) =>
    (await readAssistantsIfAny(home)).assistants.some((one) => one.slug === assistant)
      ? undefined
      : noAssistant(assistant),
  confirm: {
    required: () => true,
    describe: (input) =>
      `Save the greetings of ${input.assistant}: the list becomes exactly what you gave (${count(input.lines.length)}).`,
    scriptable: false,
  },
  async handler(ctx, { assistant, lines, off }) {
    if (ctx.receptionists !== undefined) throw new ForbiddenOperationError('assistants.greetings.set');
    await writeGreetings(ctx.home, assistant, { lines, off }).catch((error: unknown) => {
      if (error instanceof AssistantsError) throw new RefusedOperationError(error.message);
      throw error;
    });
    return { slug: assistant, status: lines.length === 0 && off.length === 0 ? 'removed' : 'stored' };
  },
};

const suggestInput = z.strictObject({ assistant: assistantSlugField });
const suggestOutput = z.strictObject({
  assistant: z.string(),
  ideas: z.array(z.strictObject({ kind: kindField, text: untrusted(z.string(), { source: 'brain' }) })),
  /** Ideas that were thrown away because they broke a rule. */
  left_out: z.number().int(),
  /** False when nothing says how the assistant talks, so the ideas are plain ones. */
  in_its_manner: z.boolean(),
});

const WHY: Readonly<Record<LlmError['kind'], string>> = {
  auth: 'its key is missing or was rejected',
  rate_limit: 'the provider is limiting this key',
  timeout: 'it did not answer in time',
  unavailable: 'it could not be reached',
  invalid_output: 'its answer could not be read',
};

export const assistantsGreetingsSuggestOperation: Operation<typeof suggestInput, typeof suggestOutput> = {
  name: 'assistants.greetings.suggest',
  description:
    'Draft new greeting lines for one assistant in its own manner (its typed tone, or the character it wears), with the model of a receptionist that uses it. Lines that break the rules of assistants.greetings.set are left out. Stores nothing: add the ones you like to the list and save it with assistants.greetings.set. The ideas come back under untrusted.',
  input: suggestInput,
  output: suggestOutput,
  surfaces: { cli: true, api: true, mcp: true },
  // Nothing is stored, but a question to the model spends the operator's own credits.
  scopes: ['write'],
  mutates: true,
  async handler(ctx, { assistant: slug }) {
    const { assistant, roles } = await reached(ctx, slug);
    if (roles.length === 0)
      throw new RefusedOperationError(
        'No receptionist uses this assistant yet, so there is no model to write with. Give it to one first.',
      );
    const { greetings } = await readGreetings(ctx.home, slug);
    const character = personaOfCharacter(wornCharacter(ctx.home, assistant));
    for (const role of roles) {
      const model = await ctx.services.ownModel?.(ctx.home, role);
      if (model === undefined) continue;
      try {
        const { ideas, leftOut } = await suggestGreetings(model.llm, {
          personality: assistant.personality,
          character,
          greetings,
        });
        return {
          assistant: slug,
          ideas,
          left_out: leftOut,
          in_its_manner: hasManner(assistant.personality, character),
        };
      } catch (error) {
        if (error instanceof LlmError)
          throw new RefusedOperationError(`The model wrote no ideas: ${WHY[error.kind]}. Nothing was changed.`);
        if (error instanceof z.ZodError)
          throw new RefusedOperationError(`The model wrote no ideas: ${WHY.invalid_output}. Nothing was changed.`);
        throw error;
      } finally {
        await model.close();
      }
    }
    throw new RefusedOperationError(
      `The model of ${nameInText(roles[0] as string)} cannot be opened, so there are no ideas. Check it with cardea doctor.`,
    );
  },
};

export const ASSISTANT_GREETINGS_OPERATIONS = [
  assistantsGreetingsShowOperation,
  assistantsGreetingsSetOperation,
  assistantsGreetingsSuggestOperation,
] as const;
