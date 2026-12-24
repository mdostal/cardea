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
import {
  DEFAULT_RESEARCH,
  RESEARCH_DEPTHS,
  RESEARCH_IN_CALLS,
  type ResearchSettings,
  researchForTemplate,
  researchRaises,
} from '../../settings/research.js';
import { parseSlug } from '../../store/slug.js';
import type { CoreWizardStep } from '../plan.js';

export const ASSISTANT_MODE_KEY = 'assistant.mode';
export const ASSISTANT_SLUG_KEY = 'assistant.slug';
export const ASSISTANT_NAME_KEY = 'assistant.name';
export const ROLE_TEMPLATE_KEY = 'role.template';
export const ROLE_ASSISTANT_KEY = 'role.assistant';
export const ROLE_KNOWLEDGE_KEY = 'role.knowledge';
export const RESEARCH_IN_CALLS_KEY = 'research.in_calls';
export const RESEARCH_DEPTH_KEY = 'research.depth';
export const RESEARCH_DRIVE_KEY = 'research.drive';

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
    help: [
      'An assistant is who answers: the name callers hear and a manner. A role is what is answered: the audience, the knowledge and the rules.',
      'One each keeps every role locked to its own assistant. One for all roles lets the same assistant answer each role you set up; the walls between roles stay where they are.',
    ].join('\n'),
    fields: [
      {
        name: ASSISTANT_MODE_KEY,
        label: 'Assistants',
        kind: 'choice',
        required: true,
        choices: [...ASSISTANT_MODES],
        default: DEFAULT_ASSISTANT_MODE,
        options: [
          { value: 'each', label: 'One each', about: 'Each role is locked to its own assistant.' },
          { value: 'shared', label: 'One for all roles', about: 'One assistant holds every role you set up.' },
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
    title: 'The assistant for all roles',
    help: 'Name an assistant you already have to give it this role too, or a new short name to add one.',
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
    help: 'What this receptionist answers. Each role is a receptionist with its own audience, knowledge, rules and memory.',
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
    ],
  };
}

/** The assistants this role may be paired with: its own, then the shared one and those already stored. */
function pairingChoices(answers: Answers, onFile?: RolesOnFile): string[] {
  const own = ownSlug(answers);
  if (!sharesAssistant(answers)) return [own];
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
    title: 'Which assistant holds this role',
    help: sharesAssistant(answers)
      ? 'The assistant for all roles holds this one too, unless you choose another.'
      : 'One each: this role is locked to its own assistant.',
    fields: [
      {
        name: ROLE_ASSISTANT_KEY,
        label: 'Assistant for this role',
        kind: 'choice',
        required: true,
        choices,
        ...(choices[0] === undefined ? {} : { default: choices[0] }),
        // One each leaves one choice, the role's own: it is taken without asking and shown on the review.
        ...(choices.length === 1 ? { silent: true } : {}),
        options: choices.map((slug) => ({
          value: slug,
          label: slug === ownSlug(answers) ? `${slug} (its own)` : slug,
        })),
      },
    ],
  };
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

export function knowledgeStep(answers: Answers): CoreWizardStep {
  const template = templateOf(answers);
  return {
    id: 'knowledge',
    title: 'What this role knows',
    help: [
      `Knowledge levels: ${DEFAULT_LEVELS.map((level) => level.id).join(', ')}.`,
      `${BASE_KNOWLEDGE} reads only this receptionist's own entries; none reads no shared level.`,
      template.audience === 'outside'
        ? 'A role for people outside reads only public levels.'
        : 'A role for the team may read levels that must not leave.',
    ].join(' '),
    fields: [
      {
        name: ROLE_KNOWLEDGE_KEY,
        label: 'Knowledge levels it reads',
        kind: 'text',
        required: true,
        default: startingKnowledge(answers),
      },
      ...researchFields(template.id),
    ],
    check(given) {
      const knowledge = knowledgeOf(given[ROLE_KNOWLEDGE_KEY]);
      if (!knowledge.ok) return knowledge.reason;
      const internal = templateOf(given).audience === 'outside' ? internalLevels(knowledge.levels ?? []) : [];
      return internal.length === 0
        ? undefined
        : `a role for people outside reads no internal level (${internal.join(', ')}); choose public levels or the internal assistant role.`;
    },
  };
}

/**
 * The research questions (PANT-3342), in plain words, filled in from the template: a sales role looks deeper and may
 * suggest work, the others stay with who the guest is and why they booked. Only public pages are ever used.
 */
function researchFields(template: string): CoreWizardStep['fields'] {
  const start = researchForTemplate(template);
  return [
    {
      name: RESEARCH_IN_CALLS_KEY,
      label: 'Use what it found out about a guest in calls it hosts?',
      kind: 'choice',
      required: true,
      choices: [...RESEARCH_IN_CALLS],
      default: start.in_calls,
      options: [
        { value: 'off', label: 'Never', about: 'It uses nothing it looked up.' },
        {
          value: 'when_hosting',
          label: 'When it runs the call without you',
          about: 'On when you are not in the call, off when you are.',
        },
        { value: 'always', label: 'Always', about: 'Also in calls you attend.' },
      ],
    },
    {
      name: RESEARCH_DEPTH_KEY,
      label: 'How much should it look into?',
      kind: 'choice',
      required: true,
      choices: [...RESEARCH_DEPTHS],
      default: start.depth,
      options: [
        { value: 'basic', label: 'Basics', about: 'Who they are and why they booked.' },
        {
          value: 'deep',
          label: 'In depth',
          about: 'Their site and public pages: likely issues, ideas of value, questions to ask.',
        },
      ],
    },
    {
      name: RESEARCH_DRIVE_KEY,
      label: 'May it suggest work and steer towards a next step?',
      kind: 'boolean',
      required: true,
      default: start.drive,
      labels: { yes: 'yes, it may suggest work', no: 'no, it only listens and answers' },
    },
  ];
}

/** The research answers (PANT-3342), each one or the template's. */
export function researchChoiceOf(answers: Answers): ResearchSettings {
  const start = researchForTemplate(templateOf(answers).id);
  const inCalls = RESEARCH_IN_CALLS.find((value) => value === answers[RESEARCH_IN_CALLS_KEY]);
  const depth = RESEARCH_DEPTHS.find((value) => value === answers[RESEARCH_DEPTH_KEY]);
  const drive = answers[RESEARCH_DRIVE_KEY];
  return {
    in_calls: inCalls ?? start.in_calls,
    depth: depth ?? start.depth,
    drive: typeof drive === 'boolean' ? drive : start.drive,
  };
}

/** True when the research answers give more than the defaults: a person confirms that (D41). */
export function researchRaised(choice: ResearchSettings): boolean {
  return (
    researchRaises.in_calls(DEFAULT_RESEARCH.in_calls, choice.in_calls) ||
    researchRaises.depth(DEFAULT_RESEARCH.depth, choice.depth) ||
    researchRaises.drive(DEFAULT_RESEARCH.drive, choice.drive)
  );
}

/** What the role answers set up, read from complete answers. */
export interface RoleChoice {
  template: string;
  audience: RoleAudience;
  /** The assistant that holds the role; its own slug under "one each". */
  assistant: string;
  /** The grants, or undefined to keep the owner default. */
  knowledge: string[] | undefined;
  /** The assistant for all roles, written before the pairing when it is not stored yet or its name changed. */
  shared?: { slug: string; name: string };
}

/** True for a role for the team, or one that reads a level that is not for everyone: both need a person (D41). */
export function readsInside(choice: Pick<RoleChoice, 'audience' | 'knowledge'>): boolean {
  return choice.audience === 'inside' || internalLevels(choice.knowledge ?? []).length > 0;
}

export function roleChoiceOf(answers: Answers): RoleChoice {
  const template = templateOf(answers);
  const knowledge = knowledgeOf(answers[ROLE_KNOWLEDGE_KEY] ?? startingKnowledge(answers));
  const shared = sharesAssistant(answers);
  const assistant =
    shared && typeof answers[ROLE_ASSISTANT_KEY] === 'string' ? answers[ROLE_ASSISTANT_KEY] : ownSlug(answers);
  return {
    template: template.id,
    audience: template.audience,
    assistant,
    knowledge: knowledge.ok ? knowledge.levels : undefined,
    ...(shared &&
    typeof answers[ASSISTANT_SLUG_KEY] === 'string' &&
    typeof answers[ASSISTANT_NAME_KEY] === 'string' &&
    assistant === answers[ASSISTANT_SLUG_KEY]
      ? { shared: { slug: answers[ASSISTANT_SLUG_KEY], name: answers[ASSISTANT_NAME_KEY].trim() } }
      : {}),
  };
}

/** The pairing the answers write for this role. */
export function pairingOf(answers: Answers): Omit<RolePairing, 'derived'> {
  const choice = roleChoiceOf(answers);
  return { role: ownSlug(answers), audience: choice.audience, defaultAssistant: choice.assistant, allowed: [] };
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
    pairingStep(answers, onFile),
    knowledgeStep(answers),
  ];
}
