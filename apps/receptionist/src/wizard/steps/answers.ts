// The wizard's answering steps (memory and rules plan 4.6, D41): whether the receptionist may answer
// callers' questions from the public knowledge, from which kinds of entry, and what it must never say.
// Off by default, and asked only of a type whose level is `responding`. Only a person confirming the
// review at the terminal turns it on; it then still waits for `response_rules.may_respond`.
import type { Answers } from '@cardea/conversation';
import {
  ANSWER_SOURCES,
  type AnswerRules,
  type AnswerRulesChange,
  type AnswerSource,
  answerSources,
  listFrom,
  neverSayList,
} from '../../answers/rules.js';
import type { CoreWizardStep } from '../plan.js';

/** The section of `settings wizard <slug> answers`, beside the capabilities. */
export const ANSWERS_SECTION = 'answers';

export const ANSWERS_STEP_ID = 'answers';
export const ANSWERS_RULES_STEP_ID = 'answers_rules';

export const ANSWERS_ENABLED_KEY = 'answers.enabled';
export const ANSWERS_SOURCES_KEY = 'answers.sources';
export const ANSWERS_NEVER_SAY_KEY = 'answers.never_say';

/** At most this many entries are listed; the rest are counted. */
const LISTED_MAX = 40;
const LISTED_CHARS = 160;

/** What the steps show and keep for a receptionist that exists; a new one has none of it. */
export interface AnswersAsk {
  /** Every entry a caller could hear, as the public reader returns it. */
  sayable: readonly { kind: string; title: string; body: string }[];
  /** The rules in use; Enter keeps them. */
  rules?: AnswerRules | undefined;
}

/** The entries a caller could hear, one line each. */
function sayableLines(ask: AnswersAsk | undefined): string[] {
  const entries = ask?.sayable ?? [];
  if (entries.length === 0) {
    return ['There is no public entry yet, so there is nothing to answer from until you add some.'];
  }
  const lines = entries.slice(0, LISTED_MAX).map(({ kind, title, body }) => {
    const text = body.replace(/\s+/g, ' ').trim();
    return `- [${kind}] ${title}: ${text.length > LISTED_CHARS ? `${text.slice(0, LISTED_CHARS)}…` : text}`;
  });
  const more = entries.length - lines.length;
  return [
    `A caller could hear ${entries.length === 1 ? 'this entry' : `these ${entries.length} entries`}:`,
    ...lines,
    ...(more > 0 ? [`and ${more} more; cardea knowledge public shows them all.`] : []),
  ];
}

const fromText = (value: Answers[string], separator: ',' | ';'): unknown =>
  listFrom(separator)(typeof value === 'string' ? value : '');

export const answeringEnabled = (answers: Answers): boolean => answers[ANSWERS_ENABLED_KEY] === true;

/** Whether to answer at all; lists what a caller could hear. */
export function answersStep(ask?: AnswersAsk): CoreWizardStep {
  return {
    id: ANSWERS_STEP_ID,
    title: "May it answer callers' questions?",
    // No commands or "slug" in the first lines, and off framed as the usual choice (PANT-2746, f21, f28).
    help: [
      'It can answer from facts you made public, such as opening hours, and from nothing else.',
      'Off, it asks who is calling and takes messages; most people start with it off.',
      'Only you can turn it on, at the terminal. In a browser, leave it off for now.',
      'To turn it on later: cardea settings rules set <short name> answers',
      'To add facts from a file: cardea knowledge import <short name> <file>',
      ...sayableLines(ask),
    ].join('\n'),
    fields: [
      {
        name: ANSWERS_ENABLED_KEY,
        label: "Answer callers' questions?",
        kind: 'boolean',
        required: true,
        labels: { yes: 'yes, from public facts only', no: 'no' },
        default: (ask?.rules?.sources.length ?? 0) > 0,
      },
    ],
  };
}

/** From which kinds, and what it never says; asked once answering is chosen. */
export function answersRulesStep(ask?: AnswersAsk): CoreWizardStep {
  const kept = ask?.rules;
  const sources = kept === undefined || kept.sources.length === 0 ? ANSWER_SOURCES : kept.sources;
  return {
    id: ANSWERS_RULES_STEP_ID,
    title: 'What may it answer about?',
    help: [
      'Tick the kinds of facts it may use.',
      'You can also list words it must never say. Put ";" between them. A reply with one of them is swapped for a safe line.',
    ].join('\n'),
    fields: [
      {
        name: ANSWERS_SOURCES_KEY,
        label: 'It may use',
        kind: 'multi',
        choices: [...ANSWER_SOURCES],
        required: true,
        default: sources.join(','),
      },
      {
        name: ANSWERS_NEVER_SAY_KEY,
        label: 'Never say (optional)',
        kind: 'text',
        required: false,
        ...(kept === undefined || kept.never_say.length === 0 ? {} : { default: kept.never_say.join('; ') }),
      },
    ],
    check(answers) {
      const kinds = answerSources.safeParse(fromText(answers[ANSWERS_SOURCES_KEY], ','));
      if (!kinds.success) return `${ANSWERS_SOURCES_KEY}: ${kinds.error.issues[0]?.message ?? 'not valid'}.`;
      if (kinds.data.length === 0)
        return `${ANSWERS_SOURCES_KEY} names no kind; choose from ${ANSWER_SOURCES.join(', ')}.`;
      const phrases = neverSayList.safeParse(fromText(answers[ANSWERS_NEVER_SAY_KEY], ';'));
      if (!phrases.success) return `${ANSWERS_NEVER_SAY_KEY}: ${phrases.error.issues[0]?.message ?? 'not valid'}.`;
      return undefined;
    },
  };
}

/**
 * What the answers of these steps change: the kinds and the phrases, or no kind at all when answering
 * was declined. The steps' own check has passed.
 */
export function answersChange(answers: Answers): AnswerRulesChange {
  if (!answeringEnabled(answers)) return { sources: [] };
  return {
    sources: fromText(answers[ANSWERS_SOURCES_KEY], ',') as AnswerSource[],
    never_say: fromText(answers[ANSWERS_NEVER_SAY_KEY], ';') as string[],
  };
}
