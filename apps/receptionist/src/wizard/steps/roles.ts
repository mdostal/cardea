// The wizard's assistants and roles steps (PANT-3336, D108), in the order setup walks them: the assistant (one
// for all roles, or one each), the role (from `roles.templates`), which assistant holds it, then the knowledge
// the role reads, by level. Phone, calendar and where it runs follow.
//
// "One each" is the default: the role is locked to its own assistant, the receptionist's own name and character.
// "One for all roles" names one assistant that each run of setup pairs its role with. A pairing that would put one
// assistant on both sides of the wall (an outside role and an inside role) shows the warning on the review page
// and is taken only from a person confirming at the terminal; from a browser it waits as a pending approval (D41).
import type { Answers } from '@cardea/conversation';
import {
  type Assistant,
  assistantNameField,
  ROLE_TEMPLATES,
  type RoleAudience,
  type RolePairing,
  wallCrossings,
  wallWarning,
} from '../../assistants/model.js';
import { defaults as DEFAULT_LEVELS, isOutsideLevel } from '../../knowledge/catalogue.js';
import { blurbField } from '../../operations/ops/fields.js';
import { parseSlug } from '../../store/slug.js';
import type { CoreWizardStep } from '../plan.js';

export const ASSISTANT_MODE_KEY = 'assistant.mode';
export const ASSISTANT_SLUG_KEY = 'assistant.slug';
export const ASSISTANT_NAME_KEY = 'assistant.name';
export const ROLE_TEMPLATE_KEY = 'role.template';
export const ROLE_ASSISTANT_KEY = 'role.assistant';
export const ROLE_KNOWLEDGE_KEY = 'role.knowledge';

export const ASSISTANT_MODES = ['each', 'shared'] as const;
export type AssistantMode = (typeof ASSISTANT_MODES)[number];
export const DEFAULT_ASSISTANT_MODE: AssistantMode = 'each';
export const DEFAULT_ROLE_TEMPLATE = 'external-receptionist';

/** Keeps the owner default: the receptionist reads only its own entries, nothing shared by the others. */
export const BASE_KNOWLEDGE = 'base';

/** The assistants and pairings stored in this install, as the plan reads them; empty on a first setup. */
export interface RolesOnFile {
  assistants: readonly Assistant[];
  pairings: readonly RolePairing[];
}

type RoleTemplate = (typeof ROLE_TEMPLATES)[number];

const templateOf = (answers: Answers): RoleTemplate =>
  ROLE_TEMPLATES.find((t) => t.id === answers[ROLE_TEMPLATE_KEY]) ??
  (ROLE_TEMPLATES.find((t) => t.id === DEFAULT_ROLE_TEMPLATE) as RoleTemplate);

/** The knowledge answer a template starts from: its level, as `knowledge.levels` grants it. */
export function templateKnowledge(template: RoleTemplate): string {
  if (template.knowledge === BASE_KNOWLEDGE) return BASE_KNOWLEDGE;
  if (template.knowledge === 'public') return 'public';
  // The inside template reads every level up to and including its own.
  const upTo = DEFAULT_LEVELS.findIndex((level) => level.id === template.knowledge);
  return DEFAULT_LEVELS.slice(0, upTo + 1)
    .map((level) => level.id)
    .join(',');
}

/**
 * The knowledge the wizard fills in: the template's level, except for an internal call centre. That type answers a
 * caller from the caller's own account records, which a grant of `public` alone would turn off, so it keeps the base.
 */
export function startingKnowledge(answers: Answers): string {
  return answers.type === 'internal-call-centre' ? BASE_KNOWLEDGE : templateKnowledge(templateOf(answers));
}

export const sharesAssistant = (answers: Answers): boolean => answers[ASSISTANT_MODE_KEY] === 'shared';

const ownSlug = (answers: Answers): string => (typeof answers.slug === 'string' ? answers.slug : '');

/** The assistant "one for all roles" suggests: one already stored, else a receptionist's own. */
function suggestedShared(answers: Answers, onFile?: RolesOnFile): { slug?: string; name?: string } {
  const known =
    onFile?.assistants.find((a) => !a.derived) ?? onFile?.assistants.find((a) => a.slug !== ownSlug(answers));
  const chosen = onFile?.assistants.find((a) => a.slug === answers[ASSISTANT_SLUG_KEY]);
  const brand = typeof answers.brand === 'string' && answers.brand !== '' ? answers.brand : undefined;
  return {
    ...(known === undefined ? {} : { slug: known.slug }),
    ...((chosen ?? known)?.name !== undefined
      ? { name: (chosen ?? known)?.name }
      : brand === undefined
        ? {}
        : { name: brand }),
  };
}

export function assistantStep(): CoreWizardStep {
  return {
    id: 'assistant',
    title: 'Assistants',
    help: 'Give this job its own assistant or share one across jobs. Run setup again to add another job. Each job keeps its own rules and memory.',
    fields: [
      {
        name: ASSISTANT_MODE_KEY,
        label: 'Assistants',
        kind: 'choice',
        required: true,
        choices: [...ASSISTANT_MODES],
        default: DEFAULT_ASSISTANT_MODE,
        options: [
          { value: 'each', label: 'One each', about: 'Use a separate assistant for each job.' },
          {
            value: 'shared',
            label: 'One for all roles',
            about: 'Create a shared assistant or reuse one you named earlier.',
          },
        ],
      },
    ],
  };
}

/** The shared assistant, asked only for "one for all roles": its short name and the name callers hear. */
export function sharedAssistantStep(answers: Answers, onFile?: RolesOnFile): CoreWizardStep {
  const suggested = suggestedShared(answers, onFile);
  return {
    id: 'assistant.shared',
    title: 'Your shared assistant',
    help: 'Use an existing short name or choose a new one. Use lowercase letters, numbers and dashes.',
    fields: [
      {
        name: ASSISTANT_SLUG_KEY,
        label: 'Short name of the assistant',
        kind: 'text',
        required: true,
        ...(suggested.slug === undefined ? {} : { suggested: suggested.slug }),
      },
      {
        name: ASSISTANT_NAME_KEY,
        label: 'Name callers hear from it',
        kind: 'text',
        required: true,
        ...(suggested.name === undefined ? {} : { suggested: suggested.name }),
      },
    ],
    check(given) {
      const slug = parseSlug(String(given[ASSISTANT_SLUG_KEY] ?? ''));
      if (!slug.ok) return `${ASSISTANT_SLUG_KEY}: ${slug.reason}`;
      const name = assistantNameField.safeParse(given[ASSISTANT_NAME_KEY]);
      return name.success ? undefined : `${ASSISTANT_NAME_KEY}: ${name.error.issues[0]?.message ?? 'not usable'}`;
    },
  };
}

export function roleStep(): CoreWizardStep {
  return {
    id: 'role',
    title: 'Role',
    help: 'Choose who the assistant helps and what it does for them.',
    fields: [
      {
        name: ROLE_TEMPLATE_KEY,
        label: 'Role',
        kind: 'choice',
        required: true,
        choices: ROLE_TEMPLATES.map((t) => t.id),
        default: DEFAULT_ROLE_TEMPLATE,
        options: ROLE_TEMPLATES.map((t) => ({ value: t.id, label: t.title, about: t.about })),
      },
      {
        name: 'blurb',
        label: 'Private note to tell this job apart (optional)',
        kind: 'text',
        required: false,
        help: 'For example, “Evening calls for the studio”. Callers never hear this.',
      },
    ],
    check: (given) => (blurbField.safeParse(given.blurb).success ? undefined : 'Keep the note to 280 characters.'),
  };
}

/** The assistants this role may be paired with: its own, then the shared one and those already stored. */
function pairingChoices(answers: Answers, onFile?: RolesOnFile): string[] {
  const own = ownSlug(answers);
  if (!sharesAssistant(answers)) return own ? [own] : [];
  const shared = typeof answers[ASSISTANT_SLUG_KEY] === 'string' ? answers[ASSISTANT_SLUG_KEY] : undefined;
  return [
    ...new Set(
      [shared, own, ...(onFile?.assistants ?? []).filter((a) => !a.derived).map((a) => a.slug)].filter(
        (slug): slug is string => slug !== undefined && slug !== '',
      ),
    ),
  ];
}

export function pairingStep(answers: Answers, onFile?: RolesOnFile): CoreWizardStep {
  const choices = pairingChoices(answers, onFile);
  return {
    id: 'pairing',
    title: 'Who can do this job?',
    help: sharesAssistant(answers)
      ? 'Pick who answers by default. Tick anyone else who may cover this job.'
      : 'Only this assistant can do this job.',
    fields: [
      {
        name: ROLE_ASSISTANT_KEY,
        label: 'Who answers by default?',
        kind: 'choice',
        required: true,
        choices,
        ...(choices[0] === undefined ? {} : { default: choices[0] }),
        options: choices.map((slug) => ({
          value: slug,
          label: assistantLabel(slug, answers, onFile),
        })),
      },
      ...(choices.length > 1 ? choices : []).map((slug) => ({
        name: `role.allow.${slug}`,
        label: `Allow ${assistantLabel(slug, answers, onFile)} as a backup`,
        kind: 'boolean' as const,
        display: 'checkbox' as const,
        required: true,
        default: false,
      })),
    ],
  };
}

function assistantLabel(slug: string, answers: Answers, onFile?: RolesOnFile) {
  const name =
    slug === ownSlug(answers)
      ? answers.brand
      : slug === answers[ASSISTANT_SLUG_KEY]
        ? answers[ASSISTANT_NAME_KEY]
        : onFile?.assistants.find((a) => a.slug === slug)?.name;
  return name ? String(name) : 'This assistant';
}

/** The knowledge levels an answer grants: `base` keeps the owner default (undefined), `none` grants none. */
export function knowledgeOf(
  value: unknown,
): { ok: true; levels: string[] | undefined } | { ok: false; reason: string } {
  const text = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (text === BASE_KNOWLEDGE) return { ok: true, levels: undefined };
  if (text === 'none') return { ok: true, levels: [] };
  const ids = text.split(',').map((id) => id.trim());
  const known = DEFAULT_LEVELS.map((level) => level.id);
  const unknown = ids.filter((id) => !known.includes(id));
  if (text === '' || unknown.length > 0) {
    return {
      ok: false,
      reason: `${ROLE_KNOWLEDGE_KEY} must be ${BASE_KNOWLEDGE}, none, or levels from ${known.join(', ')}, comma-separated.`,
    };
  }
  return { ok: true, levels: [...new Set(ids)] };
}

/** Levels in `levels` an outside role may not read (D58): every level that is not sayable to anyone. */
function internalLevels(levels: readonly string[]): string[] {
  return levels.filter((id) => {
    const level = DEFAULT_LEVELS.find((l) => l.id === id);
    return level !== undefined && !isOutsideLevel(level);
  });
}

const descriptions: Record<string, [string, string]> = {
  public: ['Public information', 'Facts anyone may hear, such as opening hours.'],
  role: ['Contact records', 'Use details about a verified contact to guide decisions.'],
  receptionist: ['Internal guidance', 'Use team notes to make decisions without quoting them.'],
  private: ['Private notes', 'Use confidential information for the team only.'],
};

function knowledgeAnswer(answers: Answers) {
  if (answers[ROLE_KNOWLEDGE_KEY] !== undefined) return answers[ROLE_KNOWLEDGE_KEY];
  const start = startingKnowledge(answers);
  const selected = DEFAULT_LEVELS.filter(({ id }) => answers[`knowledge.${id}`] ?? start.split(',').includes(id));
  return selected.map((l) => l.id).join(',') || (start === BASE_KNOWLEDGE ? start : 'none');
}

export function knowledgeStep(answers: Answers): CoreWizardStep {
  const template = templateOf(answers);
  const start = startingKnowledge(answers);
  return {
    id: 'knowledge',
    title: 'What this role knows',
    help:
      start === BASE_KNOWLEDGE
        ? 'Leave all boxes empty to use only this assistant’s own records.'
        : 'Tick the information this job needs. Leave all boxes empty to share nothing.',
    fields:
      answers[ROLE_KNOWLEDGE_KEY] !== undefined
        ? [{ name: ROLE_KNOWLEDGE_KEY, label: 'Saved knowledge choices', kind: 'text', required: true, silent: true }]
        : DEFAULT_LEVELS.filter((l) => template.audience === 'inside' || isOutsideLevel(l)).map(({ id }) => ({
            name: `knowledge.${id}`,
            label: descriptions[id]?.[0] ?? id,
            help: descriptions[id]?.[1] ?? '',
            kind: 'boolean',
            display: 'checkbox',
            required: true,
            default: start.split(',').includes(id),
          })),
    check(given) {
      const knowledge = knowledgeOf(knowledgeAnswer(given));
      if (!knowledge.ok) return knowledge.reason;
      const internal = templateOf(given).audience === 'outside' ? internalLevels(knowledge.levels ?? []) : [];
      return internal.length === 0
        ? undefined
        : `a role for people outside reads no internal level (${internal.join(', ')}); choose public levels or the internal assistant role.`;
    },
  };
}

/** What the role answers set up, read from complete answers. */
export interface RoleChoice {
  template: string;
  audience: RoleAudience;
  /** The assistant that holds the role; its own slug under "one each". */
  assistant: string;
  allowed: string[];
  /** The grants, or undefined to keep the owner default. */
  knowledge: string[] | undefined;
  /** Your shared assistant, written before the pairing when it is not stored yet or its name changed. */
  shared?: { slug: string; name: string };
}

/** True for a role for the team, or one that reads a level that is not for everyone: both need a person (D41). */
export function readsInside(choice: Pick<RoleChoice, 'audience' | 'knowledge'>): boolean {
  return choice.audience === 'inside' || internalLevels(choice.knowledge ?? []).length > 0;
}

export function roleChoiceOf(answers: Answers): RoleChoice {
  const template = templateOf(answers);
  const knowledge = knowledgeOf(knowledgeAnswer(answers));
  const shared = sharesAssistant(answers);
  const assistant =
    shared && typeof answers[ROLE_ASSISTANT_KEY] === 'string' ? answers[ROLE_ASSISTANT_KEY] : ownSlug(answers);
  const allowed = Object.keys(answers)
    .filter((key) => key.startsWith('role.allow.') && answers[key] === true)
    .map((key) => key.slice('role.allow.'.length))
    .filter((slug) => slug !== assistant);
  return {
    allowed,
    template: template.id,
    audience: template.audience,
    assistant,
    knowledge: knowledge.ok ? knowledge.levels : undefined,
    ...(shared &&
    typeof answers[ASSISTANT_SLUG_KEY] === 'string' &&
    typeof answers[ASSISTANT_NAME_KEY] === 'string' &&
    (assistant === answers[ASSISTANT_SLUG_KEY] || allowed.includes(answers[ASSISTANT_SLUG_KEY]))
      ? { shared: { slug: answers[ASSISTANT_SLUG_KEY], name: answers[ASSISTANT_NAME_KEY].trim() } }
      : {}),
  };
}

/** The pairing the answers write for this role. */
export function pairingOf(answers: Answers): Omit<RolePairing, 'derived'> {
  const choice = roleChoiceOf(answers);
  return {
    role: ownSlug(answers),
    audience: choice.audience,
    defaultAssistant: choice.assistant,
    allowed: choice.allowed,
  };
}

/** The assistants this role's pairing would put on both sides of the wall, given what is stored. */
export function roleWallCrossings(answers: Answers, pairings: readonly RolePairing[]): string[] {
  return wallCrossings({ ...pairingOf(answers), derived: false }, pairings);
}

/** The warning the review page shows for a wall-crossing pairing, or undefined. */
export function roleWallNote(answers: Answers, onFile?: RolesOnFile): string | undefined {
  if (onFile === undefined || ownSlug(answers) === '') return undefined;
  const crossings = roleWallCrossings(answers, onFile.pairings);
  if (crossings.length === 0) return undefined;
  return `Warning: ${wallWarning(ownSlug(answers), crossings)} A person confirms it at the terminal (--yes does not apply); from a browser it waits for a person's approval with cardea approve (D41).`;
}

/** The role steps, in order, for these answers. */
export function roleSteps(answers: Answers, onFile?: RolesOnFile): CoreWizardStep[] {
  return [
    assistantStep(),
    ...(sharesAssistant(answers) ? [sharedAssistantStep(answers, onFile)] : []),
    roleStep(),
    knowledgeStep(answers),
    pairingStep(answers, onFile),
  ];
}
