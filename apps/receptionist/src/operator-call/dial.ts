// Rings the operator (PANT-3665, D141). Together with the approved dispatch in core/main.ts this is the only caller
// of the phone company's dial, and it takes no number: it reads the operator's own from the store. A boundary test
// (test/boundary/operator-dial.test.ts) holds both.
import type { PlivoNumbers } from '../adapters/numbers/plivo/adapter.js';
import type { HomePath } from '../home/resolve.js';
import { type CallPurpose, readOperatorPhone } from './store.js';

/** The phone rings this long, and a call is cut at the phone company when Cardea did not end it. */
export const RING_SECONDS = 30;
export const CUT_SECONDS = 22 * 60;

/** The install's own line a call goes out on, and the signed address its answer is posted to. */
export interface OutgoingLine {
  number: string;
  answerUrl: string;
  numbers: Pick<PlivoNumbers, 'dial'>;
}

/** Rings the confirmed number, or for `confirm` the one waiting to be confirmed; the phone company's request id. */
export async function ringOperator(home: HomePath, line: OutgoingLine, purpose: CallPurpose): Promise<string> {
  const phone = await readOperatorPhone(home);
  const to = purpose === 'confirm' ? phone.pending : phone.number;
  if (to === null || phone.locked) throw new Error('No number of the operator may be rung');
  return line.numbers.dial(line.number.slice(1), to.slice(1), line.answerUrl, {
    ringSeconds: RING_SECONDS,
    cutSeconds: CUT_SECONDS,
  });
}
