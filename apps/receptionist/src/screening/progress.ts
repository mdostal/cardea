// Tells the model where the screening stands (PANT-2384): which questions have an answer recorded
// and which are left, so it does not ask a caller for something they already said. It names the
// operator's question ids only. The answers are the caller's words and never appear here: this text
// reaches the model as a `system_notice`, which is not a place for anything a caller said.
import type { ScreeningConfig } from '../contracts/index.js';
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

/** `weighing`: what they brought is being thought about, and they did not get a considered reply yet. */
export function progressNotice(
  config: ScreeningConfig,
  facts: Readonly<Record<string, unknown>>,
  known?: ReadonlySet<string>,
  weighing = false,
): string {
  const has = answeredIn(config, facts, known);
  const done = config.questions.filter((q) => has(q.id)).map((q) => q.id);
  const left = config.questions.filter((q) => !has(q.id)).map((q) => q.id);
  const answeredLine = `Screening questions already answered, do not ask them again: ${done.join(', ') || '(none)'}.`;
  if (weighing) {
    // Nothing is passed on and nothing is closed while their point is being thought about (PANT-3537).
    const later = left.length === 0 ? '' : ` Not said yet, for later: ${left.join(', ')}.`;
    return `${answeredLine}${later} What they brought is the reason for the call: do not ask what it is about, and do not take a message yet. Talk about their point first.`;
  }
  return left.length === 0
    ? `${answeredLine} No question is left: do what the rules call for next.`
    : `${answeredLine} Still without an answer before this turn: ${left.join(', ')}.`;
}
