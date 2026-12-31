// The wizard's first section, "Assistants and roles" (PANT-3336, PANT-3395, D108), in the order a person thinks:
// the assistants (who answers), the roles (what they do), who they answer for, what each role may know, and
// a grid of which assistant does which role. The model, the test talk, the phone and the rest follow.
//
// Several roles in one run. Each role is a receptionist with its own walls, knowledge and memory. The first
// ticked role in the list's order is the main one: it takes the short name, the phone, the calendar and the
// rest of the answers. Every other role is made in the same run under `<short name>-<suffix>`, with the same
// business name, model and recording choice. All are made, or none (apply.ts).
//
// Several assistants on one role. The ticked ones are the role's allowed assistants and one is the usual one,
// the default a call gets. That is the pairing of assistants/model.ts, unchanged.
//
// Protected (D41): a role for the team, knowledge that is not for everyone, an assistant on both sides of the
// wall, and a manner written in your own words are taken from a person at the terminal; from a browser or an
// AI client the whole setup waits as one pending approval.
//
// Answers files written before PANT-3395 use `assistant.mode`, `role.template` and so on, one role per run.
// `normalizeRoleAnswers` turns them into the keys below, so they set up exactly what they did.
import type { Answers } from '@cardea/conversation';
import {
  type Assistant,
  assistantNameField,
  type Personality,
  personalitySchema,
  ROLE_TEMPLATES,
  type RoleAudience,
  type RolePairing,
  wallCrossings,
  wallWarning,
} from '../../assistants/model.js';
import { JOB_SUFFIX } from '../../assistants/names.js';
import { defaults as DEFAULT_LEVELS, isOutsideLevel } from '../../knowledge/catalogue.js';
import { parseSlug, SLUG_MAX_LENGTH } from '../../store/slug.js';
import { pickedOf } from '../options.js';
import type { CoreWizardStep, PlanField } from '../plan.js';
import { freeShortName, shortNameFrom } from '../short-name.js';

/** The section's title: one card on the review, and "step 2 of 6" on its steps. */
export const ROLES_SECTION_TITLE = 'Assistants and roles';

export const ROLES_KEY = 'roles';
export const GRID_STEP_ID = 'who_does_what';
export const KNOWLEDGE_STEP_ID = 'knowledge';

/** How many assistants one run adds; more can be added later. */
export const ASSISTANTS_MAX = 6;

type AssistantPart = 'name' | 'manner' | 'words' | 'look' | 'slug' | 'more';
export const assistantKey = (n: number, part: AssistantPart): string => `assistant.${n}.${part}`;

type RolePart = 'knowledge' | 'assistants' | 'usual';
export const roleKey = (template: string, part: RolePart): string => `role.${template}.${part}`;

type RoleTemplate = (typeof ROLE_TEMPLATES)[number];
export type RoleTemplateId = RoleTemplate['id'];
export const DEFAULT_ROLE_TEMPLATE: RoleTemplateId = 'external-receptionist';

/** Each role in the words of the wizard, and the end of its short name when it is not the main one. */
const ROLE_WORDS: Readonly<Record<RoleTemplateId, { title: string; about: string; suffix: string }>> = Object.freeze({
  'external-receptionist': {
    title: 'Front desk',
    about: 'Answers anyone who gets in touch. Says who you are and what you do, and takes messages.',
    suffix: JOB_SUFFIX['external-receptionist'],
  },
  'general-screener': {
    title: 'Call screener',
    about: 'Asks who is calling and why, so you only talk to the people you want to.',
    suffix: JOB_SUFFIX['general-screener'],
  },
  sales: {
    title: 'Sales',
    about: 'Talks with people who may want to buy. Explains what you offer and asks what they need.',
    suffix: JOB_SUFFIX.sales,
  },
  'internal-assistant': {
    title: 'Team assistant',
    about: 'Helps you and your team only. It may read notes that must not go outside.',
    suffix: JOB_SUFFIX['internal-assistant'],
  },
});

/** The knowledge boxes, in plain words. The value is the level's id (knowledge/catalogue.ts). */
const KNOWLEDGE_WORDS: Readonly<Record<string, { label: string; about: string }>> = Object.freeze({
  public: {
    label: 'Public information',
    about: 'What anyone may hear, such as your opening hours, your address and what you offer.',
  },
  role: {
    label: 'Notes about people',
    about: 'What you noted about the person it is talking with. It uses these to decide. It does not read them out.',
  },
  receptionist: {
    label: 'Your own guidance',
    about: 'How you want things handled. It uses this to decide. It does not read it out.',
  },
  private: {
    label: 'Private notes',
    about: 'Only for you and your team. Never for people outside.',
  },
});

/** The manners setup offers. Each is a fixed text of ours; `own` asks for the operator's words. */
export const MANNERS = ['plain', 'warm', 'calm', 'brief', 'own'] as const;
export type Manner = (typeof MANNERS)[number];
export const DEFAULT_MANNER: Manner = 'plain';
const MANNER_WORDS: Readonly<Record<Manner, { label: string; about: string; tone?: string }>> = Object.freeze({
  plain: { label: 'Clear and polite', about: 'No special style.' },
  warm: {
    label: 'Warm and friendly',
    about: 'Takes a little time with people.',
    tone: 'Warm and friendly. Takes a little time with people.',
  },
  calm: {
    label: 'Calm and businesslike',
    about: 'Professional, with little small talk.',
    tone: 'Calm, professional and businesslike, with little small talk.',
  },
  brief: {
    label: 'Short and direct',
    about: 'Gets to the point quickly.',
    tone: 'Short and direct. Gets to the point quickly and stays polite.',
  },
  own: { label: 'In my own words', about: 'You describe it on the next page.' },
});

/** The assistants and pairings stored in this install, as the plan reads them; empty on a first setup. */
export interface RolesOnFile {
  assistants: readonly Assistant[];
  pairings: readonly RolePairing[];
  /** The receptionists that have a character installed, whose look and voice an assistant may take. */
  characters?: readonly { slug: string; id: string; name: string }[];
}

/** A first setup: nothing is stored yet, and the roles of the run itself may still cross the wall. */
const NOTHING_ON_FILE: RolesOnFile = { assistants: [], pairings: [] };

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

export const roleTitle = (template: string): string => ROLE_WORDS[template as RoleTemplateId]?.title ?? template;

/** The ticked roles in the list's order, the main one first; the front desk while none is ticked. */
export function rolesOf(answers: Answers): RoleTemplate[] {
  const picked = pickedOf(answers[ROLES_KEY] ?? DEFAULT_ROLE_TEMPLATE);
  const chosen = ROLE_TEMPLATES.filter((template) => picked.includes(template.id));
  return chosen.length > 0 ? [...chosen] : ROLE_TEMPLATES.filter((t) => t.id === DEFAULT_ROLE_TEMPLATE);
}

const mainSlug = (answers: Answers): string => text(answers.slug);

/** The short name of one role: the main one has the operator's, every other one its own ending. */
export function roleSlug(answers: Answers, template: string): string {
  const slug = mainSlug(answers);
  if (slug === '' || rolesOf(answers)[0]?.id === template) return slug;
  const ending = `-${ROLE_WORDS[template as RoleTemplateId]?.suffix ?? template}`;
  return `${slug.slice(0, SLUG_MAX_LENGTH - ending.length).replace(/-+$/, '')}${ending}`;
}

/** The short names this run makes besides the main one. */
export function extraSlugs(answers: Answers): string[] {
  return mainSlug(answers) === ''
    ? []
    : rolesOf(answers)
        .slice(1)
        .map((template) => roleSlug(answers, template.id));
}

/** Why the short name cannot be used with the roles ticked, or undefined. */
export function roleSlugProblem(answers: Answers, taken: readonly string[] = []): string | undefined {
  for (const slug of extraSlugs(answers)) {
    const parsed = parseSlug(slug);
    if (!parsed.ok) return parsed.reason;
    if (taken.includes(slug)) return `${slug} already exists here. Choose another short name.`;
  }
  return undefined;
}

// Assistants

/** One assistant this run names. */
export interface AssistantSetup {
  slug: string;
  name: string;
  personality: Personality;
  character: string | null;
  /** Already stored under this name: used as it is, nothing about it changes. */
  stored: boolean;
  /** Its manner is in the operator's own words: a protected change (D41). */
  ownWords: boolean;
}

/** How many assistant pages these answers show: the first, and one more after each "add another". */
function assistantCount(answers: Answers): number {
  let count = 1;
  while (count < ASSISTANTS_MAX && answers[assistantKey(count, 'more')] === true) count += 1;
  return count;
}

const storedAssistants = (onFile?: RolesOnFile): Assistant[] => (onFile?.assistants ?? []).filter((a) => !a.derived);

const mannerOf = (value: unknown): Manner => MANNERS.find((manner) => manner === value) ?? DEFAULT_MANNER;

/**
 * The assistants these answers name, in order. A name that is already stored means that assistant, as it is.
 * A new one gets a short name from its name, clear of the assistants and receptionists that exist.
 */
export function assistantsOf(answers: Answers, onFile?: RolesOnFile): AssistantSetup[] {
  const stored = storedAssistants(onFile);
  const used = new Set([...stored.map((a) => a.slug), ...(onFile?.pairings ?? []).map((pairing) => pairing.role)]);
  const named: AssistantSetup[] = [];
  for (let n = 1; n <= assistantCount(answers); n += 1) {
    const name = text(answers[assistantKey(n, 'name')]);
    if (name === '') continue;
    const given = text(answers[assistantKey(n, 'slug')]);
    const known =
      given === ''
        ? stored.find((a) => a.name.toLowerCase() === name.toLowerCase())
        : stored.find((a) => a.slug === given && a.name === name);
    if (known !== undefined) {
      if (named.some((other) => other.slug === known.slug)) continue;
      named.push({ ...known, stored: true, ownWords: false });
      continue;
    }
    const manner = mannerOf(answers[assistantKey(n, 'manner')]);
    const words = manner === 'own' ? text(answers[assistantKey(n, 'words')]) : '';
    const tone = manner === 'own' ? words : MANNER_WORDS[manner].tone;
    const look = text(answers[assistantKey(n, 'look')]);
    // A short name given by an older answers file may rename the assistant stored under it.
    const before = given === '' ? undefined : stored.find((a) => a.slug === given);
    const slug =
      given !== '' ? given : (freeShortName(shortNameFrom(name) ?? `assistant-${n}`, used) ?? `assistant-${n}`);
    used.add(slug);
    named.push({
      slug,
      name,
      personality: tone === undefined || tone === '' ? (before?.personality ?? {}) : { tone },
      character:
        look !== '' && look !== 'none'
          ? (onFile?.characters?.find((c) => c.slug === look)?.id ?? look)
          : (before?.character ?? null),
      stored: false,
      ownWords: words !== '',
    });
  }
  return named;
}

const list = (names: readonly string[]): string =>
  names.length < 2 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;

function assistantStep(n: number, answers: Answers, onFile?: RolesOnFile): CoreWizardStep {
  const stored = storedAssistants(onFile);
  // A script that gives only the business or short name, as before, keeps the receptionist's own name (nothing
  // is stored).
  const mayBeEmpty = n === 1 && (stored.length > 0 || text(answers.brand) !== '' || mainSlug(answers) !== '');
  const looks = onFile?.characters ?? [];
  const name = assistantKey(n, 'name');
  return {
    id: `assistant.${n}`,
    title: n === 1 ? 'Who answers?' : 'Another assistant',
    help: [
      ...(n === 1
        ? ['An assistant is who people talk to. Give it a name and a manner. Next you choose what it does.']
        : ['Give this one a name and a manner too.']),
      ...(stored.length > 0
        ? [
            `You already have ${list(stored.map((a) => a.name))}. Type that name to use ${stored.length === 1 ? 'it' : 'one of them'} as is${n === 1 ? ', or leave the name empty to pick later' : ''}.`,
          ]
        : n === 1
          ? ['If someone sincerely asks whether it is a person, it always tells the truth.']
          : []),
    ].join('\n'),
    fields: [
      {
        name,
        label: "Assistant's name",
        kind: 'text',
        required: !mayBeEmpty,
        ...(mayBeEmpty ? { default: '' } : {}),
        help: 'The name people hear, for example Nora.',
      },
      {
        name: assistantKey(n, 'manner'),
        label: 'Manner',
        kind: 'choice',
        required: true,
        choices: [...MANNERS],
        default: DEFAULT_MANNER,
        options: MANNERS.map((value) => ({
          value,
          label: MANNER_WORDS[value].label,
          about: MANNER_WORDS[value].about,
        })),
      },
      // Offered only when there is one to take: a character is brought in at the terminal (D41).
      ...(looks.length === 0
        ? []
        : [
            {
              name: assistantKey(n, 'look'),
              label: 'Look and voice',
              kind: 'choice' as const,
              required: true,
              choices: ['none', ...looks.map((look) => look.slug)],
              default: 'none',
              options: [
                { value: 'none', label: 'The standard voice', about: 'Meetings show a plain default picture.' },
                ...looks.map((look) => ({
                  value: look.slug,
                  label: `The same as ${look.name}`,
                  about: 'Uses the picture and voice already set up there.',
                })),
              ],
            },
          ]),
      {
        name: assistantKey(n, 'slug'),
        label: 'Short name of the assistant',
        kind: 'text',
        required: false,
        silent: true,
        default: '',
      },
      ...(n >= ASSISTANTS_MAX
        ? []
        : [
            {
              name: assistantKey(n, 'more'),
              label: 'Add another assistant',
              kind: 'boolean' as const,
              required: true,
              default: false,
              labels: { yes: 'add another', no: 'no, go on' },
              display: 'checkbox' as const,
            },
          ]),
    ],
    check(given) {
      const typed = text(given[name]);
      if (typed === '') return undefined;
      const parsed = assistantNameField.safeParse(typed);
      if (!parsed.success) return `${name}: ${parsed.error.issues[0]?.message ?? 'not usable'}`;
      const slug = text(given[assistantKey(n, 'slug')]);
      if (slug !== '') {
        const ok = parseSlug(slug);
        if (!ok.ok) return `${assistantKey(n, 'slug')}: ${ok.reason}`;
      }
      for (let other = 1; other < n; other += 1) {
        if (text(given[assistantKey(other, 'name')]).toLowerCase() === typed.toLowerCase())
          return `${name}: you already added ${typed}. Give this one another name.`;
      }
      return undefined;
    },
  };
}

function wordsStep(n: number, answers: Answers): CoreWizardStep {
  const field = assistantKey(n, 'words');
  const name = text(answers[assistantKey(n, 'name')]) || 'the assistant';
  return {
    id: `assistant.${n}.words`,
    title: `How should ${name} come across?`,
    help: 'One or two sentences, for example: "Cheerful and quick, with a dry sense of humour."\nYour own words need your OK before anything is made.',
    fields: [{ name: field, label: 'Manner in your own words', kind: 'text', required: true }],
    check(given) {
      const parsed = personalitySchema.shape.tone.safeParse(given[field]);
      return parsed.success ? undefined : `${field}: ${parsed.error.issues[0]?.message ?? 'not usable'}`;
    },
  };
}

// Roles

function rolesStep(): CoreWizardStep {
  return {
    id: ROLES_KEY,
    title: 'What should they do?',
    help: 'A role is a job, such as the front desk or sales. Tick one or more. Each role keeps its own notes and its own memory. You can add more later.',
    fields: [
      {
        name: ROLES_KEY,
        label: 'Roles',
        kind: 'multi',
        required: true,
        choices: ROLE_TEMPLATES.map((t) => t.id),
        default: DEFAULT_ROLE_TEMPLATE,
        options: ROLE_TEMPLATES.map((t) => ({
          value: t.id,
          label: ROLE_WORDS[t.id].title,
          about: ROLE_WORDS[t.id].about,
        })),
      },
    ],
  };
}

// Knowledge

/** The levels a role starts with: public for people outside, everything for the team. */
export function templateKnowledge(template: Pick<RoleTemplate, 'knowledge'>): string {
  // The screener keeps to what is written for it alone: nothing is ticked.
  if (template.knowledge === 'base') return '';
  const upTo = DEFAULT_LEVELS.findIndex((level) => level.id === template.knowledge);
  return DEFAULT_LEVELS.slice(0, upTo + 1)
    .map((level) => level.id)
    .join(',');
}

/** The levels a role may be given at all: a role for people outside reads only what anyone may hear (D58). */
const offeredLevels = (template: RoleTemplate): string[] =>
  DEFAULT_LEVELS.filter((level) => template.audience === 'inside' || isOutsideLevel(level)).map((level) => level.id);

/** The levels an answer grants: undefined when nothing is ticked (only what is written for the role itself). */
export function knowledgeOf(value: unknown): string[] | undefined {
  // `none`, from older answers files, grants nothing at all, the role's own public notes included.
  if (text(value).toLowerCase() === 'none') return [];
  const ids = pickedOf(value);
  return ids.length === 0 ? undefined : ids;
}

const internalLevels = (levels: readonly string[]): string[] =>
  levels.filter((id) => {
    const level = DEFAULT_LEVELS.find((candidate) => candidate.id === id);
    return level === undefined || !isOutsideLevel(level);
  });

function knowledgeField(template: RoleTemplate): PlanField {
  const title = ROLE_WORDS[template.id].title;
  return {
    name: roleKey(template.id, 'knowledge'),
    label: `${title} may use`,
    kind: 'multi',
    required: false,
    choices: offeredLevels(template),
    accepts: ['none'],
    default: templateKnowledge(template),
    options: offeredLevels(template).map((id) => ({
      value: id,
      label: KNOWLEDGE_WORDS[id]?.label ?? id,
      ...(KNOWLEDGE_WORDS[id] === undefined ? {} : { about: KNOWLEDGE_WORDS[id].about }),
    })),
  };
}

function knowledgeStep(answers: Answers): CoreWizardStep {
  const roles = rolesOf(answers);
  const inside = roles.some((role) => role.audience === 'inside');
  const outside = roles.some((role) => role.audience === 'outside');
  return {
    id: KNOWLEDGE_STEP_ID,
    title: 'What may each one know?',
    help: [
      'Tick what each role may use. You write the information itself after setup.',
      'With nothing ticked, a role knows only what you write for that role.',
      ...(outside ? ['A role for people outside never gets your private notes.'] : []),
      ...(inside ? ['A team assistant needs your OK before it is made.'] : []),
    ].join('\n'),
    fields: roles.map(knowledgeField),
    check(given) {
      for (const role of rolesOf(given)) {
        const internal = internalLevels(knowledgeOf(given[roleKey(role.id, 'knowledge')]) ?? []);
        if (role.audience === 'outside' && internal.length > 0)
          return `a role for people outside reads no internal level (${internal.join(', ')}).`;
      }
      return undefined;
    },
  };
}

// Who does what

/** One column of the grid: an assistant a role may be given. */
interface Candidate {
  slug: string;
  name: string;
}

/** The assistants the grid offers: those named in this run, then those already stored. */
function candidatesOf(answers: Answers, onFile?: RolesOnFile): Candidate[] {
  const named = assistantsOf(answers, onFile);
  const rest = storedAssistants(onFile).filter((a) => !named.some((one) => one.slug === a.slug));
  return [...named, ...rest].map(({ slug, name }) => ({ slug, name }));
}

/** Whom each role starts with: the first assistant, and the second one for the team when there is one. */
function startingAssistant(template: RoleTemplate, answers: Answers, onFile?: RolesOnFile): string {
  const named = assistantsOf(answers, onFile);
  const outside = rolesOf(answers).some((role) => role.audience === 'outside');
  const pick = template.audience === 'inside' && outside ? (named[1] ?? named[0]) : named[0];
  return pick?.slug ?? '';
}

function gridStep(answers: Answers, onFile?: RolesOnFile): CoreWizardStep {
  const roles = rolesOf(answers);
  const candidates = candidatesOf(answers, onFile);
  const named = assistantsOf(answers, onFile);
  const options = candidates.map(({ slug, name }) => ({ value: slug, label: name }));
  // One assistant, or none named: there is nothing to choose, so nothing is asked.
  const settled = named.length === candidates.length && candidates.length <= 1;
  const fields = roles.flatMap((role): PlanField[] => {
    const pick = roleKey(role.id, 'assistants');
    const usual = roleKey(role.id, 'usual');
    const start = startingAssistant(role, answers, onFile);
    const ticked = pickedOf(answers[pick] ?? start).filter((slug) => candidates.some((one) => one.slug === slug));
    const title = ROLE_WORDS[role.id].title;
    // Once the ticks are answered only those can be the usual one; the page itself shows every assistant.
    const choices = answers[pick] === undefined ? options : options.filter((one) => ticked.includes(one.value));
    return [
      {
        name: pick,
        label: title,
        kind: 'multi',
        required: named.length > 0,
        choices: options.map((one) => one.value),
        options: options.map((one) => ({ ...one })),
        default: start,
        // Nothing named now, but some are stored: a person is offered the first of them.
        ...(named.length === 0 && candidates[0] !== undefined ? { suggested: candidates[0].slug } : {}),
        ...(settled ? { silent: true } : {}),
      },
      {
        name: usual,
        label: `Usual one for ${title}`,
        kind: 'choice',
        required: false,
        choices: choices.map((one) => one.value),
        options: choices.map((one) => ({ ...one })),
        default: ticked[0] ?? '',
        dependsOn: pick,
        ...(settled || (answers[pick] !== undefined && ticked.length <= 1) ? { silent: true } : {}),
      },
    ];
  });
  return {
    id: GRID_STEP_ID,
    title: 'Who does what?',
    help: [
      'Tick who may do each role. Several may do the same one. The usual one answers unless you say otherwise.',
      'Several assistants can later share one role, mixed by weight and compared: `cardea roles assign <role> --pick mix`, then `cardea assistants compare`.',
    ].join('\n'),
    grid: {
      rows: roles.map((role) => ({
        label: ROLE_WORDS[role.id].title,
        pick: roleKey(role.id, 'assistants'),
        usual: roleKey(role.id, 'usual'),
      })),
    },
    fields,
    check(given) {
      for (const role of rolesOf(given)) {
        const ticked = pickedOf(given[roleKey(role.id, 'assistants')]);
        const usual = text(given[roleKey(role.id, 'usual')]);
        if (usual !== '' && !ticked.includes(usual)) {
          const name = candidates.find((one) => one.slug === usual)?.name ?? usual;
          return `${name} is the usual one for ${ROLE_WORDS[role.id].title}, so tick ${name} there too.`;
        }
      }
      return undefined;
    },
  };
}

// What the answers come to

/** One role the answers set up. */
export interface RoleChoice {
  template: RoleTemplateId;
  title: string;
  /** The receptionist's short name. */
  slug: string;
  audience: RoleAudience;
  /** The usual assistant; the role's own short name when it answers under its own name. */
  assistant: string;
  /** The others it allows. */
  allowed: string[];
  /** The grants, or undefined to read only what is written for the role itself. */
  knowledge: string[] | undefined;
}

export function roleChoicesOf(answers: Answers, onFile?: RolesOnFile): RoleChoice[] {
  return rolesOf(answers).map((template): RoleChoice => {
    const slug = roleSlug(answers, template.id);
    const ticked = pickedOf(
      answers[roleKey(template.id, 'assistants')] ?? startingAssistant(template, answers, onFile),
    );
    const usual = text(answers[roleKey(template.id, 'usual')]);
    const assistant = ticked.includes(usual) ? usual : (ticked[0] ?? slug);
    const starting = templateKnowledge(template);
    const given = answers[roleKey(template.id, 'knowledge')] ?? starting;
    // An internal call centre answers a caller from the caller's own account records. A grant of public alone
    // would turn those off, so the starting answer keeps what that type has without a grant.
    const keepsAccounts = answers.type === 'internal-call-centre' && given === starting;
    return {
      template: template.id,
      title: ROLE_WORDS[template.id].title,
      slug,
      audience: template.audience,
      assistant,
      allowed: ticked.filter((one) => one !== assistant),
      knowledge: keepsAccounts ? undefined : knowledgeOf(given),
    };
  });
}

/** The main role: the one the phone, the calendar and the rest of the answers belong to. */
export function roleChoiceOf(answers: Answers, onFile?: RolesOnFile): RoleChoice {
  return roleChoicesOf(answers, onFile)[0] as RoleChoice;
}

/** True for a role for the team, or one that reads a level that is not for everyone: both need a person (D41). */
export function readsInside(choice: Pick<RoleChoice, 'audience' | 'knowledge'>): boolean {
  return choice.audience === 'inside' || internalLevels(choice.knowledge ?? []).length > 0;
}

/** The pairing one role is stored with. */
export function pairingOf(choice: RoleChoice): Omit<RolePairing, 'derived'> {
  return {
    role: choice.slug,
    audience: choice.audience,
    defaultAssistant: choice.assistant,
    allowed: [...choice.allowed],
  };
}

/** Each role whose pairing would put an assistant on both sides of the wall, given what is stored. */
export function roleWallCrossings(
  answers: Answers,
  onFile: Pick<RolesOnFile, 'assistants' | 'pairings'>,
): { role: string; assistants: string[] }[] {
  const next = roleChoicesOf(answers, onFile).map((choice) => ({ ...pairingOf(choice), derived: false }));
  const all = [...onFile.pairings.filter((p) => !next.some((one) => one.role === p.role)), ...next];
  return next.flatMap((pairing) => {
    const assistants = wallCrossings(pairing, all);
    return assistants.length === 0 ? [] : [{ role: pairing.role, assistants }];
  });
}

/** The warning of a wall-crossing setup, one line per assistant and role, or undefined. */
export function wallRefusal(crossings: readonly { role: string; assistants: string[] }[]): string | undefined {
  const last = crossings.at(-1);
  return last === undefined ? undefined : wallWarning(last.role, last.assistants);
}

/**
 * Whether these answers need a person at the terminal (D41), read from normalised answers: a role for the
 * team, knowledge that is not for everyone, an assistant on both sides of the wall, or a manner in own words.
 */
export function rolesNeedPerson(answers: Answers, onFile?: RolesOnFile): boolean {
  return (
    roleChoicesOf(answers, onFile).some(readsInside) ||
    assistantsOf(answers, onFile).some((assistant) => assistant.ownWords) ||
    roleWallCrossings(answers, onFile ?? NOTHING_ON_FILE).length > 0
  );
}

/** Text someone typed, safe on one terminal line: quoted, with control and direction characters escaped. */
const quoted = (value: string): string =>
  JSON.stringify(value).replace(
    /[\u007f-\u009f\u2028-\u202e\u2066-\u2069]/gu,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );

/** What a person approves when a setup waits for them: each role, what it reads, and each assistant (D41). */
export function roleApprovalSummary(given: Answers): string {
  const normalized = normalizeRoleAnswers(given);
  const answers = normalized.ok ? normalized.answers : given;
  const assistants = assistantsOf(answers);
  const named = (slug: string) => assistants.find((one) => one.slug === slug)?.name ?? slug;
  const roles = roleChoicesOf(answers).map((role) => {
    const reads = role.knowledge === undefined ? 'its own notes only' : role.knowledge.join(', ') || 'nothing shared';
    const who = [role.assistant, ...role.allowed].map((slug) => quoted(named(slug))).join(', ');
    return `${role.title} (${role.slug}; ${role.audience === 'inside' ? 'for the team only' : 'for people outside'}; reads: ${reads}; done by ${who})`;
  });
  const words = assistants
    .filter((assistant) => assistant.ownWords)
    .map((assistant) => ` ${quoted(assistant.name)} is described as ${quoted(assistant.personality.tone ?? '')}.`);
  const other = Object.keys(answers).filter(
    (key) => /^(persona|context_asks)\./.test(key) && answers[key] !== '' && typeof answers[key] === 'string',
  );
  return `Set up ${roles.join('; ')}.${words.join('')}${other.length === 0 ? '' : ` Also sets ${other.join(', ')}.`}`;
}

/** What the review says about the roles besides their answers: what else is made, and what needs a person. */
export function roleNotes(answers: Answers, onFile?: RolesOnFile): string[] {
  if (mainSlug(answers) === '') return [];
  const roles = roleChoicesOf(answers, onFile);
  const main = roles[0];
  const notes: string[] = [];
  if (roles.length > 1 && main !== undefined) {
    notes.push(
      `This makes ${roles.length} roles: ${list(roles.map((role) => `${role.title} (${role.slug})`))}. All of them are made, or none.`,
      `The phone, the calendar and other tools you set up here belong to ${main.title}. You can add them to the others later.`,
    );
  }
  const crossings = roleWallCrossings(answers, onFile ?? NOTHING_ON_FILE);
  const warning = wallRefusal(crossings);
  if (warning !== undefined) {
    notes.push(
      `Warning: ${warning} A person confirms it at the terminal (--yes does not apply); from a browser it waits for a person's approval (D41, D110).`,
    );
  } else if (rolesNeedPerson(answers, onFile)) {
    notes.push('From a browser, this waits for your OK. Nothing is made until you give it.');
  }
  return notes;
}

/** The steps up to the roles: each assistant, then what they do. */
export function assistantSteps(answers: Answers, onFile?: RolesOnFile): CoreWizardStep[] {
  const pages: CoreWizardStep[] = [];
  for (let n = 1; n <= assistantCount(answers); n += 1) {
    pages.push(assistantStep(n, answers, onFile));
    if (answers[assistantKey(n, 'manner')] === 'own') pages.push(wordsStep(n, answers));
  }
  return [...pages, rolesStep()];
}

/** The steps after "who do they answer for": what each role knows, and the grid. */
export function roleSteps(answers: Answers, onFile?: RolesOnFile): CoreWizardStep[] {
  return [knowledgeStep(answers), gridStep(answers, onFile)];
}

// Answers files

const LEGACY_MODE = 'assistant.mode';
const LEGACY_SLUG = 'assistant.slug';
const LEGACY_NAME = 'assistant.name';
const LEGACY_TEMPLATE = 'role.template';
const LEGACY_ASSISTANT = 'role.assistant';
const LEGACY_KNOWLEDGE = 'role.knowledge';
const LEGACY_KEYS = [LEGACY_MODE, LEGACY_SLUG, LEGACY_NAME, LEGACY_TEMPLATE, LEGACY_ASSISTANT, LEGACY_KNOWLEDGE];

/** Every field an answers file may hold for this section: the pages above, and the keys of older files. */
export function roleAnswerFields(): PlanField[] {
  const every: PlanField[] = [rolesStep().fields[0] as PlanField];
  for (let n = 1; n <= ASSISTANTS_MAX; n += 1) {
    every.push(...assistantStep(n, {}).fields, ...wordsStep(n, {}).fields);
    every.push({ name: assistantKey(n, 'look'), label: 'Look and voice', kind: 'text', required: false });
  }
  for (const template of ROLE_TEMPLATES) {
    every.push(
      knowledgeField(template),
      { name: roleKey(template.id, 'assistants'), label: ROLE_WORDS[template.id].title, kind: 'text', required: false },
      { name: roleKey(template.id, 'usual'), label: 'Usual one', kind: 'text', required: false },
    );
  }
  every.push(
    { name: LEGACY_MODE, label: 'Assistants', kind: 'choice', required: false, choices: ['each', 'shared'] },
    { name: LEGACY_SLUG, label: 'Short name of the assistant', kind: 'text', required: false },
    { name: LEGACY_NAME, label: 'Name callers hear from it', kind: 'text', required: false },
    {
      name: LEGACY_TEMPLATE,
      label: 'Role',
      kind: 'choice',
      required: false,
      choices: ROLE_TEMPLATES.map((template) => template.id),
    },
    { name: LEGACY_ASSISTANT, label: 'Assistant for this role', kind: 'text', required: false },
    { name: LEGACY_KNOWLEDGE, label: 'Knowledge levels it reads', kind: 'text', required: false },
  );
  return every;
}

/**
 * Turns the role answers of older files (one role, `assistant.mode`) into this section's own keys. Answers
 * without any of them come back as they are. Two keys that say different things are refused, naming them.
 */
export function normalizeRoleAnswers(answers: Answers): { ok: true; answers: Answers } | { ok: false; reason: string } {
  if (!LEGACY_KEYS.some((key) => answers[key] !== undefined)) return { ok: true, answers };
  const out: Record<string, Answers[string]> = { ...answers };
  for (const key of LEGACY_KEYS) delete out[key];
  const clash = (from: string, to: string) => ({
    ok: false as const,
    reason: `${from} and ${to} are both given and differ; give one.`,
  });
  const template = text(answers[LEGACY_TEMPLATE]);
  if (template !== '') {
    if (out[ROLES_KEY] !== undefined && out[ROLES_KEY] !== template) return clash(LEGACY_TEMPLATE, ROLES_KEY);
    out[ROLES_KEY] = template;
  }
  const main = rolesOf(out)[0]?.id ?? DEFAULT_ROLE_TEMPLATE;
  if (answers[LEGACY_KNOWLEDGE] !== undefined) {
    const given = text(answers[LEGACY_KNOWLEDGE]).toLowerCase();
    const value = given === 'base' ? '' : given;
    const key = roleKey(main, 'knowledge');
    if (out[key] !== undefined && out[key] !== value) return clash(LEGACY_KNOWLEDGE, key);
    out[key] = value;
  }
  if (answers[LEGACY_MODE] !== 'shared') return { ok: true, answers: out };
  const slug = text(answers[LEGACY_SLUG]);
  const name = text(answers[LEGACY_NAME]);
  const holder = text(answers[LEGACY_ASSISTANT]) || slug;
  if (holder === '') {
    return {
      ok: false,
      reason: `${LEGACY_MODE} shared needs ${LEGACY_SLUG} and ${LEGACY_NAME}. New answers files give ${assistantKey(1, 'name')} instead.`,
    };
  }
  // Its own short name: the role answers under its own name, and the shared assistant is not written.
  if (holder === text(answers.slug)) return { ok: true, answers: out };
  if (holder === slug) {
    if (name === '') return { ok: false, reason: `${LEGACY_NAME} is required with ${LEGACY_SLUG}.` };
    out[assistantKey(1, 'name')] = name;
    out[assistantKey(1, 'slug')] = slug;
  }
  out[roleKey(main, 'assistants')] = holder;
  return { ok: true, answers: out };
}
