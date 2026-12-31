// Reading the person's answer (D158 point 3). The rule is strict on purpose: an answer counts only when the
// whole message is one of a few plain words. "Yes, but…", "probably", "approve? no" or a long sentence is
// unclear, and unclear is never a yes. No model reads the answer; these word lists are the whole parser.

export type ChoiceReading =
  | { readonly kind: 'approve' }
  | { readonly kind: 'reject'; readonly reason?: string }
  | { readonly kind: 'stop' }
  | { readonly kind: 'unclear' };

export type YesNoReading = 'yes' | 'no' | 'stop' | 'unclear';

const APPROVE = new Set(['approve', 'approved', 'i approve', 'yes approve', 'yes', 'yes i approve']);
const REJECT = new Set(['reject', 'rejected', 'i reject', 'no reject', 'no', 'no i reject', 'decline']);
const YES = new Set(['yes', 'yes that is right', 'yes thats right', 'correct', 'right', 'confirm', 'confirmed']);
const NO = new Set(['no', 'no that is wrong', 'wrong', 'not right', 'cancel']);
const STOP = new Set(['stop', 'stop all', 'stop everything', 'stop all answers']);
const REASON_LEAD = /^(?:reject|no|decline)\s*(?:because|[:,-])\s*(.+)$/is;

/** Lower case, single spaces, apostrophes and the punctuation people end a message with dropped. */
export function normalise(text: string): string {
  return text
    .toLowerCase()
    .replace(/[’']/g, '')
    .replace(/[.!,;:]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function readChoice(text: string): ChoiceReading {
  const said = normalise(text);
  if (STOP.has(said)) return { kind: 'stop' };
  if (APPROVE.has(said)) return { kind: 'approve' };
  if (REJECT.has(said)) return { kind: 'reject' };
  const withReason = REASON_LEAD.exec(text.trim());
  if (withReason?.[1]?.trim()) return { kind: 'reject', reason: withReason[1].trim() };
  return { kind: 'unclear' };
}

export function readYesNo(text: string): YesNoReading {
  const said = normalise(text);
  if (STOP.has(said)) return 'stop';
  if (YES.has(said)) return 'yes';
  if (NO.has(said)) return 'no';
  return 'unclear';
}

export function isStop(text: string): boolean {
  return STOP.has(normalise(text));
}
