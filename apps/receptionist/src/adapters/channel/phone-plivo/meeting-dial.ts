// The one place Cardea starts a phone call to a meeting at Plivo (PANT-4256, D33): the fourth place that may dial there
// at all (test/boundary/operator-dial.test.ts). Only `meeting.ts` imports it, and only the shared leg table's `join`
// calls `place` (test/boundary/meeting-dial-only-from-join.test.ts), which checks the number against the number policy
// immediately before. It decides nothing itself.
//
// What Plivo does with it is known from its documentation only, read on 29 December 2026 (docs/live-checks.yaml):
//   place    POST Call/ with `ring_timeout` and `time_limit` ("maximum duration of the call in seconds", at most a
//            day). No machine detection: a conference bridge is a machine, and its greeting must not be waited out.
//   full     HTTP 403 "Concurrency Limit Breached" when the account has as many calls up as it may
//   hang up  DELETE Call/{uuid}/ for a call that is up, DELETE Request/{uuid}/ for one that is not yet
// The meeting's digits are not sent with `send_digits` ("after call is connected", with no word on whether the answer
// waits for them) but with `<DTMF async="false">` in the answer, which ends before the stream opens.
import { NumbersError } from '../../../contracts/numbers.js';
import type { PlivoNumbers } from '../../numbers/plivo/adapter.js';
import { MeetingDialError, type MeetingDialer } from '../phone-meeting/dialer.js';

export type MeetingNumbers = Pick<PlivoNumbers, 'dial' | 'cancel' | 'hangUp'>;

const isGone = (error: unknown): boolean => error instanceof NumbersError && error.kind === 'not_found';

export function createPlivoMeetingDialer(account: () => Promise<MeetingNumbers | undefined>): MeetingDialer {
  const signedIn = async (): Promise<MeetingNumbers> => {
    const numbers = await account().catch(() => undefined);
    if (numbers === undefined) throw new MeetingDialError('The phone account is not set up.');
    return numbers;
  };
  return {
    async place(call) {
      const numbers = await signedIn();
      try {
        return await numbers.dial(call.from.slice(1), call.to.slice(1), call.answerUrl, {
          ringSeconds: call.ringSeconds,
          cutSeconds: call.limitSeconds,
          detectMachine: false,
        });
      } catch (error) {
        const full = error instanceof NumbersError && error.kind === 'quota';
        throw new MeetingDialError(
          full
            ? 'The phone account has as many calls up as it may.'
            : 'The phone company did not start the call to the meeting.',
          full,
        );
      }
    },
    async hangUp(callId) {
      const numbers = await signedIn();
      try {
        await numbers.hangUp(callId).catch((error: unknown) => {
          if (!isGone(error)) throw error;
          return numbers.cancel(callId);
        });
      } catch (error) {
        // Neither a call nor a request: it is over, which is what was asked for.
        if (!isGone(error)) throw new MeetingDialError('The phone company did not end the call to the meeting.');
      }
    },
  };
}
