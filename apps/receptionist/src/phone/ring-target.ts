// Rings the phone of one configured target on an outgoing call of its own (PANT-4151). Besides the approved dispatch
// and the call to the operator this is the only caller of the phone company's dial. It takes the id of a target and
// reads the number itself; nothing here takes a number to ring. A boundary test (test/boundary/operator-dial.test.ts)
// holds that.
import type { PlivoNumbers } from '../adapters/numbers/plivo/adapter.js';
import { type ForwardTargetResolver, NumbersError } from '../contracts/index.js';

const E164 = /^\+[1-9]\d{1,14}$/;
/** Once two people talk on the leg it is cut at the phone company after this long, whatever Cardea does. */
export const LEG_CUT_SECONDS = 4 * 60 * 60;

export type RingNumbers = Pick<PlivoNumbers, 'dial' | 'cancel' | 'hangUp' | 'moveTo'>;

export interface RingAsk {
  /** The line the call goes out on, and the signed address its answer is posted to. */
  line: { number: string; answerUrl: string };
  /** The caller's own number, which is never rung for them; empty when it is withheld. */
  callerNumber: string;
  ringSeconds: number;
}
export type RingStarted =
  | { rang: true; request: string; number: string }
  | { rang: false; why: 'unknown_target' | 'callers_own_phone' | 'line_full' | 'refused' };

/** Rings the phone behind `targetId`. Never throws: a phone that cannot be rung is a phone nobody answered. */
export async function ringTarget(
  targets: Pick<ForwardTargetResolver, 'resolve'>,
  numbers: Pick<RingNumbers, 'dial'>,
  targetId: string,
  ask: RingAsk,
): Promise<RingStarted> {
  try {
    const target = await targets.resolve(targetId);
    if (target === undefined || !E164.test(target.e164)) return { rang: false, why: 'unknown_target' };
    if (target.e164 === ask.callerNumber || target.e164 === ask.line.number)
      return { rang: false, why: 'callers_own_phone' };
    const request = await numbers.dial(ask.line.number.slice(1), target.e164.slice(1), ask.line.answerUrl, {
      ringSeconds: ask.ringSeconds,
      cutSeconds: LEG_CUT_SECONDS,
    });
    return { rang: true, request, number: target.e164 };
  } catch (error) {
    return { rang: false, why: error instanceof NumbersError && error.kind === 'quota' ? 'line_full' : 'refused' };
  }
}
