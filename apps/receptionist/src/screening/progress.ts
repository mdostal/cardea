// Tells the model where the screening stands (PANT-2384): which questions have an answer recorded
// and which are left, so it does not ask a caller for something they already said. It names the
// operator's question ids only. The answers are the caller's words and never appear here: this text
// reaches the model as a `system_notice`, which is not a place for anything a caller said.
import type { ScreeningConfig } from '../contracts/index.js';
import { answerKind } from './answer-shape.js';
import { sanitiseFacts } from './gate.js';

/** `known` are ids answered by what the receptionist held about the caller at the start (PANT-3001). */
function answeredIn(
  config: ScreeningConfig,
  facts: Readonly<Record<string, unknown>>,
  known: ReadonlySet<string> = new Set(),
): (id: string) => boolean {
  const answered = sanitiseFacts(config, facts);
  return (id) => known.has(id) || (answered[id] ?? '').trim() !== '';
}

/** What code asks when the model proposes a forward too early: the operator's own question, word for word. */
export function nextRequiredQuestion(
  config: ScreeningConfig,
  facts: Readonly<Record<string, unknown>>,
  known?: ReadonlySet<string>,
): string | undefined {
  const has = answeredIn(config, facts, known);
  return config.questions.find((q) => q.required && !has(q.id))?.ask;
}

/**
 * `weighing`: what they brought is being thought about, and they did not get a considered reply yet. `talk`: where the
 * real talk about their enquiry stands (talk-first.ts), in place of going on to the next step.
 */
export function progressNotice(
  config: ScreeningConfig,
  facts: Readonly<Record<string, unknown>>,
  known?: ReadonlySet<string>,
  weighing = false,
  talk?: string,
): string {
  const has = answeredIn(config, facts, known);
  const done = config.questions.filter((q) => has(q.id)).map((q) => q.id);
  const open = config.questions.filter((q) => !has(q.id));
  // Named apart, or it reads as a gap to fill and a private caller is asked for a company (PANT-3628).
  const company = open.filter((q) => !q.required && answerKind(q) === 'company').map((q) => q.id);
  const left = open.map((q) => q.id).filter((id) => !company.includes(id));
  const optional = company
    .map((id) => ` ${id} is optional: ask it only when the caller speaks for a company.`)
    .join('');
  const answeredLine = `Screening questions already answered, do not ask them again: ${done.join(', ') || '(none)'}.`;
  if (weighing) {
    // Nothing is passed on and nothing is closed while their point is being thought about (PANT-3537).
    const later = left.length === 0 ? '' : ` Not said yet, for later: ${left.join(', ')}.`;
    return `${answeredLine}${later} What they brought is the reason for the call: do not ask what it is about, and do not take a message yet. Talk about their point first.${optional}${talk === undefined ? '' : ` ${talk}`}`;
  }
  return left.length === 0
    ? `${answeredLine} ${talk ?? 'No question is left: do what the rules call for next.'}${optional}`
    : `${answeredLine} Still without an answer before this turn: ${left.join(', ')}.${optional}${talk === undefined ? '' : ` ${talk}`}`;
}
