// Screening configuration (s1-screening-policy, D19, D21, D35). Operator
// settings only: validated strictly, control characters stripped from every
// operator text field, forward-target numbers normalised to E.164. The numbers
// stay in core (`numbersOf`); the rules text sees target ids and labels only.
import { parsePhoneNumberFromString } from 'libphonenumber-js';
import { z } from 'zod';
import { PERSON_ANSWER_RULE, tellsTheTruth } from '../character/automated-line.js';
import {
  type ScreeningConfig,
  SELLER_HANDLINGS,
  SELLERS_DEFAULT_SIGNS,
  SELLERS_KEEP_LIMIT,
  SELLERS_SIGN_MAX,
  SELLERS_SIGNS_MAX,
  SELLERS_STANDING_OFFER_MAX,
} from '../contracts/index.js';
import { fillAnswersFor, NAMELESS_ASSISTANT, SOMEBODY } from '../store/answers-for.js';

/** Default tone for a receptionist's persona (D62, s6-pitch-or-chance): a setting default, not code in rules. */
export const DEFAULT_PERSONA_TONE = "warm, direct and firm about the operator's time";

/** Caps on the operator's screening fields, in characters unless stated. */
export const SCREENING_CAPS = Object.freeze({
  receptionistName: 60,
  personaRole: 80,
  personaTone: 120,
  personaBio: 300,
  lines: 10,
  line: 200,
  questions: 6,
  ask: 200,
  targets: 3,
  label: 60,
  greeting: 300,
  personAnswer: 300,
  closingLine: 300,
});

/** A forward target as the operator configured it; `e164` never leaves core. */
export interface ForwardTarget {
  id: string;
  label: string;
  /** Absent only for the operator's own phone, whose number is read at the moment of the call. */
  e164?: string;
  /** The operator's own confirmed phone (D141, PANT-3738), kept as a reference and never as a number. */
  own?: true;
}

/** The validated screening setup: the contract's `ScreeningConfig` plus each target's number for core. */
export interface ScreeningSetup extends ScreeningConfig {
  forwardTargets: readonly ForwardTarget[];
}

// C0 and C1 controls, DEL included; newlines and tabs too, so every field is one line.
// biome-ignore lint/suspicious/noControlCharactersInRegex: matching control characters is the point
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/g;

/** Removes control characters and surrounding whitespace from operator text. */
export function stripControl(text: string): string {
  return text.replace(CONTROL, '').trim();
}

const operatorText = (max: number) =>
  z
    .string()
    .transform(stripControl)
    .pipe(z.string().min(1, 'must not be empty').max(max, `at most ${max} characters`));

// Four digits in a row is the start of a number; ids and labels never carry one.
const NO_NUMBER = (text: string) => !/\d{4}/.test(text.replace(/[\s().-]/g, ''));

const lineList = z
  .array(operatorText(SCREENING_CAPS.line))
  .max(SCREENING_CAPS.lines, `at most ${SCREENING_CAPS.lines} lines`);

const QuestionSchema = z.strictObject({
  id: z.string().regex(/^[a-z0-9_]{1,24}$/, 'lowercase letters, digits and _ only, 1 to 24'),
  ask: operatorText(SCREENING_CAPS.ask),
  required: z.boolean().default(true),
});

/** The questions a new receptionist asks unless the operator changes them. */
export const DEFAULT_QUESTIONS = Object.freeze([
  Object.freeze({ id: 'name', ask: 'May I have your name?', required: true }),
  // Optional (PANT-3628): somebody who calls for themselves has no company, and is not asked for one.
  Object.freeze({ id: 'company', ask: 'Which company are you calling from?', required: false }),
  Object.freeze({ id: 'reason', ask: 'What is the call about?', required: true }),
]);

const targetName = {
  // The same shape the model's forward action takes (ActionSchema), so a configured id is always proposable.
  id: z.string().regex(/^[a-z0-9-]{1,32}$/, 'lowercase letters, digits and - only, 1 to 32'),
  label: operatorText(SCREENING_CAPS.label).refine(NO_NUMBER, 'must not contain a number'),
};
const NumberTargetSchema = z.strictObject({
  ...targetName,
  e164: z.string().transform((value, ctx) => {
    const parsed = parsePhoneNumberFromString(value.trim());
    if (!parsed?.isValid()) {
      ctx.addIssue({ code: 'custom', message: 'not a valid phone number in international format' });
      return z.NEVER;
    }
    return parsed.number as string;
  }),
});
const OwnTargetSchema = z.strictObject({ ...targetName, own: z.literal(true) });
/** A number, or the operator's own phone; which one is told by `own`, so a refusal names the field at fault. */
const TargetSchema = z.unknown().transform((value, ctx): ForwardTarget => {
  const own = typeof value === 'object' && value !== null && 'own' in value;
  const result = (own ? OwnTargetSchema : NumberTargetSchema).safeParse(value);
  if (result.success) return result.data;
  for (const issue of result.error.issues) ctx.addIssue({ ...issue } as Parameters<typeof ctx.addIssue>[0]);
  return z.NEVER;
});

export const DEFAULT_CLOSING_LINES = Object.freeze({
  forwarded: 'Thank you. I am putting you through now.',
  messageTaken: 'Thank you. I will pass your message on. Goodbye.',
  limit: 'I am sorry, I have to end the call now. Goodbye.',
});

const ClosingLinesSchema = z.strictObject({
  forwarded: operatorText(SCREENING_CAPS.closingLine).default(DEFAULT_CLOSING_LINES.forwarded),
  messageTaken: operatorText(SCREENING_CAPS.closingLine).default(DEFAULT_CLOSING_LINES.messageTaken),
  limit: operatorText(SCREENING_CAPS.closingLine).default(DEFAULT_CLOSING_LINES.limit),
});

const PersonaSchema = z.strictObject({
  role: operatorText(SCREENING_CAPS.personaRole).optional(),
  tone: operatorText(SCREENING_CAPS.personaTone).default(DEFAULT_PERSONA_TONE),
  bio: operatorText(SCREENING_CAPS.personaBio).optional(),
});

const SellersConfigSchema = z.strictObject({
  signs: z
    .array(operatorText(SELLERS_SIGN_MAX))
    .max(SELLERS_SIGNS_MAX, `at most ${SELLERS_SIGNS_MAX} signs`)
    .default(() => [...SELLERS_DEFAULT_SIGNS]),
  standingOffer: operatorText(SELLERS_STANDING_OFFER_MAX).optional(),
  keepLimit: z
    .number()
    .int()
    .min(SELLERS_KEEP_LIMIT.min)
    .max(SELLERS_KEEP_LIMIT.max)
    .default(SELLERS_KEEP_LIMIT.default),
  handling: z.enum(SELLER_HANDLINGS).optional(),
  askOnePager: z.boolean().optional(),
});

const ASKS_WHO = 'Who am I speaking with?';
const OFFERS_HELP = 'What can I do for you?';

/**
 * The greeting used when the operator wrote none: the assistant's name when it has one, and whom it answers for.
 * It does not open with being automated (D136): the operator turns that on in their own line, and the fixed rules
 * still answer the question truthfully whenever somebody asks (D52).
 */
export function defaultGreeting(receptionistName: string, assistantName?: string): string {
  if (receptionistName === SOMEBODY)
    return assistantName === undefined
      ? 'Hello. Who am I speaking with?'
      : `Hello, this is ${assistantName}. Who am I speaking with?`;
  return assistantName === undefined
    ? `Hello, you have reached ${receptionistName}. Who am I speaking with?`
    : `Hello, this is ${assistantName} with ${receptionistName}. Who am I speaking with?`;
}

/** The default before D136, which installs stored as if somebody had written it. It counts as not written. */
const oldDefault = (receptionistName: string, ask: string): string =>
  `Hello, this is the automated assistant for ${receptionistName}. ${ask}`;

/** The greeting the operator wrote, or `undefined` for the default. */
export function writtenGreeting(greeting: string | undefined, receptionistName: string): string | undefined {
  if (greeting === undefined) return undefined;
  if (greeting === oldDefault(receptionistName, ASKS_WHO)) return undefined;
  return greeting === oldDefault(receptionistName, OFFERS_HELP) ? teamGreeting(receptionistName) : greeting;
}

/**
 * A greeting as callers hear it: `{name}` is the assistant that answers and `{answers_for}` whom it answers for,
 * as in a meeting's opening line. Without a name of its own the assistant goes by whom it answers for.
 */
export const renderGreeting = (greeting: string, receptionistName: string, assistantName?: string): string =>
  fillAnswersFor(greeting, receptionistName).replaceAll(
    '{name}',
    assistantName ?? (receptionistName === SOMEBODY ? NAMELESS_ASSISTANT : receptionistName),
  );

/**
 * What it says when somebody sincerely asks whether it is a person, unless the operator wrote their own (PANT-3621):
 * "I'm <name>, an AI assistant for <whom it answers for>", said that way and no other (PANT-4924).
 */
export const DEFAULT_PERSON_ANSWER =
  "No, I'm not a person. I'm {name}, an AI assistant for {answers_for}. How can I help?";
const NAMELESS_PERSON_ANSWER = "No, I'm not a person. I'm an AI assistant for {answers_for}. How can I help?";
/** The same for a person who gave no name (PANT-4260). */
const SOMEBODYS_PERSON_ANSWER =
  "No, I'm not a person. I'm {name}, an AI assistant taking calls for somebody. How can I help?";

/** That answer as it is said: the operator's own line, then the character's, then the default. */
export function personAnswerOf(
  config: Pick<ScreeningConfig, 'personAnswer' | 'characterPersona' | 'receptionistName' | 'assistantName'>,
): string {
  const { receptionistName, assistantName } = config;
  const character = config.characterPersona?.automated_line;
  const line =
    config.personAnswer ??
    (character !== undefined && tellsTheTruth(character) ? character : undefined) ??
    (receptionistName === SOMEBODY
      ? SOMEBODYS_PERSON_ANSWER
      : assistantName === undefined
        ? NAMELESS_PERSON_ANSWER
        : DEFAULT_PERSON_ANSWER);
  return renderGreeting(line, receptionistName, assistantName);
}

/** The greeting of a role for the team: it offers help and does not ask who is there. */
export function teamGreeting(receptionistName: string, assistantName?: string): string {
  return defaultGreeting(receptionistName, assistantName).replace(ASKS_WHO, OFFERS_HELP);
}

/** Strict schema for the operator's screening configuration; parses to a `ScreeningSetup`. */
export const ScreeningConfigSchema = z
  .strictObject({
    receptionistName: operatorText(SCREENING_CAPS.receptionistName),
    /** It answers for a person, not for a company (PANT-4260). */
    personal: z.boolean().optional(),
    persona: PersonaSchema.optional(),
    operatorSegments: lineList.default([]),
    fitCriteria: lineList.default([]),
    questions: z
      .array(QuestionSchema)
      .min(1, 'at least one question')
      .max(SCREENING_CAPS.questions, `at most ${SCREENING_CAPS.questions} questions`)
      .default(() => DEFAULT_QUESTIONS.map((q) => ({ ...q }))),
    forwardTargets: z
      .array(TargetSchema)
      .max(SCREENING_CAPS.targets, `at most ${SCREENING_CAPS.targets} targets`)
      .default([]),
    greeting: operatorText(SCREENING_CAPS.greeting).optional(),
    personAnswer: operatorText(SCREENING_CAPS.personAnswer).refine(tellsTheTruth, PERSON_ANSWER_RULE).optional(),
    closingLines: ClosingLinesSchema.default({ ...DEFAULT_CLOSING_LINES }),
    sellers: SellersConfigSchema.optional(),
  })
  .superRefine((config, ctx) => {
    duplicates(config.questions, 'questions', ctx);
    duplicates(config.forwardTargets, 'forwardTargets', ctx);
  })
  .transform(
    (config): ScreeningSetup => ({
      ...config,
      greeting: writtenGreeting(config.greeting, config.receptionistName) ?? defaultGreeting(config.receptionistName),
    }),
  );

function duplicates(items: readonly { id: string }[], field: string, ctx: z.RefinementCtx): void {
  const seen = new Set<string>();
  items.forEach((item, index) => {
    if (seen.has(item.id))
      ctx.addIssue({ code: 'custom', path: [field, index, 'id'], message: `duplicate id ${item.id}` });
    seen.add(item.id);
  });
}

/** One rejected field: its dotted path and why. */
export interface ScreeningConfigIssue {
  field: string;
  message: string;
}

/** The configuration did not validate; `issues` name each rejected field. */
export class ScreeningConfigError extends Error {
  override name = 'ScreeningConfigError';
  constructor(readonly issues: readonly ScreeningConfigIssue[]) {
    super(`invalid screening config: ${issues.map((i) => `${i.field}: ${i.message}`).join('; ')}`);
  }
}

/** Validates operator input. Returns the frozen setup, or throws `ScreeningConfigError` naming each rejected field. */
export function parseScreeningConfig(input: unknown): ScreeningSetup {
  const result = ScreeningConfigSchema.safeParse(input);
  if (!result.success) {
    throw new ScreeningConfigError(
      result.error.issues.map((issue) => ({
        field: issue.path.length > 0 ? issue.path.join('.') : (unknownKeys(issue) ?? '(root)'),
        message: issue.message,
      })),
    );
  }
  return deepFreeze(result.data);
}

function unknownKeys(issue: z.core.$ZodIssue): string | undefined {
  return issue.code === 'unrecognized_keys' ? issue.keys.join(',') : undefined;
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const inner of Object.values(value)) deepFreeze(inner);
    Object.freeze(value);
  }
  return value;
}

/** The number table, target id to E.164. Core only: it never reaches the rules text, the model or a reply. */
export function numbersOf(config: ScreeningSetup): ReadonlyMap<string, string> {
  return new Map(config.forwardTargets.flatMap(({ id, e164 }) => (e164 === undefined ? [] : [[id, e164] as const])));
}
