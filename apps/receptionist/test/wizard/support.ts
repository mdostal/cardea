// Test-only adapters and a scripted prompter for the wizard tests. The adapters belong to the
// application's real capability ids, so the plan is built the way it is in the product.
import {
  type AdapterDescriptor,
  type Answers,
  createRegistry,
  type Registry,
  Secret,
  type WizardStep,
} from '@cardea/conversation';
import { z } from 'zod';
import { CAPABILITY_IDS } from '../../src/capabilities.js';
import type { PlanField } from '../../src/wizard/plan.js';
import type { WizardApplyInput, WizardApplyOutcome, WizardPrompter } from '../../src/wizard/runner.js';

export function testAdapter(id: `${string}.${string}`, wizardSteps: readonly WizardStep[]): AdapterDescriptor<string> {
  return {
    descriptorVersion: 1,
    id,
    capability: id.slice(0, id.indexOf('.')),
    title: `Test ${id}`,
    summary: 'A test-only adapter.',
    firstParty: true,
    settingsVersion: 1,
    settingsSchema: z.strictObject({}),
    secrets: [],
    wizardSteps,
    doctor: async () => [{ level: 'ok', message: `${id} is ready` }],
    create: async () => ({}),
  };
}

const INFO: WizardStep = { id: 'info', title: 'Built-in memory', help: 'Nothing to set.', fields: [] };

/** A numbers adapter with a secret, a choice and a step shown only for one choice. */
export const NUMBERS_ALPHA_STEPS: readonly WizardStep[] = [
  {
    id: 'account',
    title: 'Alpha account',
    fields: [
      { name: 'ACCOUNT_KEY', label: 'Account key', kind: 'secret', required: true },
      { name: 'plan', label: 'Plan', kind: 'choice', required: true, choices: ['local', 'national'] },
    ],
  },
  {
    id: 'region',
    title: 'Alpha region',
    fields: [{ name: 'region', label: 'Region', kind: 'text', required: true }],
    when: (answers) => answers.plan === 'local',
    check: (answers) => (/^[a-z]{2}$/.test(String(answers.region)) ? undefined : 'region is two letters, like "ny".'),
  },
];

/** The application's capabilities with two memory adapters and one numbers adapter; nothing else is served. */
export function testRegistry(extra: readonly AdapterDescriptor<string>[] = []): Registry {
  return createRegistry({
    capabilities: CAPABILITY_IDS,
    adapters: [
      testAdapter('memory.builtin', [INFO]),
      testAdapter('memory.other', [{ ...INFO, title: 'Other memory' }]),
      testAdapter('numbers.alpha', NUMBERS_ALPHA_STEPS),
      ...extra,
    ],
  });
}

/** The three answers of the simplest path. */
export const IDENTITY = { slug: 'studio', brand: 'Example Studio', blurb: 'Design consulting.' } satisfies Answers;

/** What a script that names no assistant answers to the assistants and roles pages (PANT-3395). */
export const ROLE_DEFAULTS = {
  'assistant.1.name': '',
  'assistant.1.manner': 'plain',
  'assistant.1.slug': '',
  'assistant.1.more': false,
  roles: 'external-receptionist',
  'role.external-receptionist.knowledge': 'public',
  'role.external-receptionist.assistants': '',
  'role.external-receptionist.usual': '',
} satisfies Answers;

/** What a script answers to the model pages and "Talk to it first?": a hosted model, and on with the rest. */
export const MODEL_DEFAULTS = { 'model.skip': false, 'where.models': 'hosted', 'talk.first': false } satisfies Answers;

/** What Enter answers to "Where it runs" (s11-where-it-runs): this machine, started by hand. */
export const WHERE_DEFAULTS = {
  'where.place': 'this-machine',
  'where.start_at_boot': false,
  'operator_address.provider': 'none',
} satisfies Answers;

/** The person every scripted prompter is: one assistant called Nora, and every part set up before the talk. */
const PERSON = { 'assistant.1.name': 'Nora', 'talk.first': false };

export interface ApplySpy {
  calls: WizardApplyInput[];
  apply(input: WizardApplyInput): Promise<WizardApplyOutcome>;
}

export function applySpy(outcome: WizardApplyOutcome = { ok: true, lines: ['created'] }): ApplySpy {
  const calls: WizardApplyInput[] = [];
  return {
    calls,
    apply: async (input) => {
      calls.push(input);
      return outcome;
    },
  };
}

export interface ScriptedPrompter extends WizardPrompter {
  asked: string[];
  shown: string[];
  problems: string[];
}

/**
 * A prompter that answers from `replies`, keyed by field; a list is used up one reply per time the
 * field is asked. A field with no reply takes what Enter would give: its suggestion, or its default. The
 * assistant's name has no default for a person, so it is Nora unless a test says otherwise.
 */
export function scriptedPrompter(
  replies: Record<string, string | boolean | (string | boolean)[]> = {},
  opts: { confirm?: boolean } = {},
): ScriptedPrompter {
  const queues = new Map(
    Object.entries({ ...PERSON, ...replies }).map(([key, value]) => [key, Array.isArray(value) ? [...value] : [value]]),
  );
  const reply = (field: PlanField): string | boolean | undefined => {
    const queue = queues.get(field.name);
    if (queue === undefined) return field.suggested ?? field.default;
    return queue.length > 1 ? queue.shift() : queue[0];
  };
  const prompter: ScriptedPrompter = {
    asked: [],
    shown: [],
    problems: [],
    step: (title, help) => void prompter.shown.push(title, ...(help === undefined ? [] : [help])),
    say: (lines) => void prompter.shown.push(...lines),
    problem(lines) {
      prompter.problems.push(...lines);
      // A step that keeps refusing the same script would be asked for ever.
      if (prompter.problems.length > 50) throw new Error(`scripted prompter: ${lines.join(' ')}`);
    },
    async ask(field, validate) {
      prompter.asked.push(field.name);
      const value = reply(field) ?? '';
      const problem = validate(value);
      // A real prompt keeps asking; the script fails loudly instead of looping.
      if (problem !== undefined) throw new Error(`scripted prompter: ${problem}`);
      return value;
    },
    async askSecret(field) {
      prompter.asked.push(field.name);
      const value = reply(field);
      return typeof value === 'string' && value !== '' ? Secret.of(value) : undefined;
    },
    confirm: async () => opts.confirm ?? true,
  };
  return prompter;
}

/** A prompter for runs that must ask nothing: every method throws. */
export function forbiddenPrompter(): WizardPrompter & { calls: number } {
  const refuse = (): never => {
    prompter.calls += 1;
    throw new Error('a scripted run touched the prompter');
  };
  const prompter = {
    calls: 0,
    step: refuse,
    say: refuse,
    problem: refuse,
    ask: refuse,
    askSecret: refuse,
    confirm: refuse,
  };
  return prompter;
}
