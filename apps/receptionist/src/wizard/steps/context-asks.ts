// The wizard's "Asking for context first" step (PANT-2946, S13.8, D16, D62, G29). When triage routes a message to
// `request_context_first`, Cardea drafts a reply made only of the operator's own lines; this step is where the
// operator writes them during setup. Every line is optional, so Enter on each stores nothing and no context-first
// ask is drafted until the operator writes one (later with `cardea settings set <slug> context_asks.<key> ...`).
//
// The lines are the protected `context_asks` block (D41): an answer that writes any line counts only from the
// terminal; over the API and MCP, receptionist.add with one waits for a person's approval.
import type { Answers } from '@cardea/conversation';
import {
  CONTEXT_ASK_KEYS,
  CONTEXT_ASK_LINE_MAX,
  type ContextAskKey,
  type ContextAsks,
  contextAsksBlock,
} from '../../settings/context-asks.js';
import type { CoreWizardStep } from '../plan.js';

export const CONTEXT_ASKS_STEP_ID = 'context_asks';
export const CONTEXT_ASKS_NOW_STEP_ID = 'context_asks_now';
/** Whether the operator writes the lines during setup; Enter (no) leaves them for settings and asks nothing more. */
export const CONTEXT_ASKS_NOW_KEY = 'context_asks.now';

/** True when the operator chose to write the lines now, so the step with the lines is asked. */
export function writesContextAsksNow(answers: Answers): boolean {
  return answers[CONTEXT_ASKS_NOW_KEY] === true;
}

/** The answer key of one line: the same name as the setting it becomes. */
export const contextAskAnswerKey = (key: ContextAskKey): string => `context_asks.${key}`;

const LABELS: Readonly<Record<ContextAskKey, string>> = {
  opening: 'First line of the reply',
  compensation: 'When a message does not say what it pays',
  scope: 'When a message does not say what the work is',
  role: 'When the job does not match what you do',
  general: 'For anything else that is missing',
  async_video: 'To offer a short recorded video instead of a call',
  screener_call: 'To offer a short first call (the earliest date is added)',
  closing: 'Last line of the reply',
};

const text = (value: Answers[string]): string => (typeof value === 'string' ? value.trim() : '');

/** The lines these answers write, or why one is not usable. A line left empty is not written. */
export function contextAsksOfAnswers(
  answers: Answers,
): { ok: true; asks: ContextAsks } | { ok: false; reason: string } {
  const given: Partial<Record<ContextAskKey, string>> = {};
  for (const key of CONTEXT_ASK_KEYS) {
    const line = text(answers[contextAskAnswerKey(key)]);
    if (line !== '') given[key] = line;
  }
  const parsed = contextAsksBlock.safeParse(given);
  if (!parsed.success) {
    return { ok: false, reason: `${parsed.error.issues.map((issue) => issue.message).join('; ')}.` };
  }
  return { ok: true, asks: given };
}

/** True when the answers write no line: nothing is stored, so nothing needs a person's approval. */
export function contextAsksAreEmpty(answers: Answers): boolean {
  const result = contextAsksOfAnswers(answers);
  return result.ok && Object.keys(result.asks).length === 0;
}

export const CONTEXT_ASKS_NOW_STEP: CoreWizardStep = {
  id: CONTEXT_ASKS_NOW_STEP_ID,
  title: 'Asking for more details',
  help: [
    'Some messages leave out what the work is, what it pays or who is asking.',
    'The assistant can then draft a reply that asks for it. You can write the lines of that reply yourself.',
    'Most people leave this for later.',
  ].join('\n'),
  fields: [
    {
      name: CONTEXT_ASKS_NOW_KEY,
      label: 'Write those lines now?',
      kind: 'boolean',
      required: true,
      default: false,
      labels: { yes: 'yes, write them now', no: 'later' },
    },
  ],
};

export const CONTEXT_ASKS_STEP: CoreWizardStep = {
  id: CONTEXT_ASKS_STEP_ID,
  title: 'Your lines when details are missing',
  help: [
    'The reply uses only what you write here. It never adds a price you did not write.',
    `Each line has at most ${CONTEXT_ASK_LINE_MAX} characters. Leave a line empty to leave it out.`,
  ].join('\n'),
  fields: CONTEXT_ASK_KEYS.map((key) => ({
    name: contextAskAnswerKey(key),
    label: LABELS[key],
    kind: 'text' as const,
    required: false,
  })),
  check: (answers) => {
    const result = contextAsksOfAnswers(answers);
    return result.ok ? undefined : result.reason;
  },
};
