// The one place Cardea starts a phone call (j3-dial-in-join, meetings plan 4.3): the carrier requests
// of a dial-in join, through the `twilio` SDK. Only `meeting.ts` imports it, and only its `join` calls
// `place` (test/boundary/meeting-dial-only-from-join.test.ts). It takes a number the number policy
// allowed; it decides nothing itself.
//
// The API (twilio 6.4.0), read on 2026-12-13 at https://www.twilio.com/docs/voice/api/call-resource:
//   place    calls.create({ to, from, url, method, timeout, timeLimit, statusCallback, statusCallbackEvent })
//            POST /2010-04-01/Accounts/{sid}/Calls.json. `timeLimit`: "The maximum duration of the call in
//            seconds". The call runs the TwiML at `url` once it is answered. Machine detection is not asked for.
//   hang up  calls(sid).update({ status: 'completed' }): "terminate" a call in progress or ringing
//   extend   calls(sid).update({ timeLimit })
// The meeting's digits are not sent with `sendDigits` ("a maximum length of 32 digits", and the page does
// not say whether the TwiML waits for them) but with `<Play digits>` in the TwiML, which ends before the
// conversation relay opens.
//
// The credentials are revealed only here, to hand them to the SDK. A failure carries nothing the
// carrier sent: the caller gets `MeetingDialError` with Cardea's own words.
import type { Secret } from '@cardea/conversation';
import twilio from 'twilio';
import type { TwilioHttpClient } from '../../numbers/twilio/client.js';

/** The carrier account the receptionist's number is on, read at the moment of each request. */
export interface MeetingDialAccount {
  credentials(): Promise<{ accountSid: Secret; authToken: Secret } | undefined>;
  /** Test seam: the SDK's HTTP client. */
  httpClient?: TwilioHttpClient;
}

export class MeetingDialError extends Error {
  override readonly name = 'MeetingDialError';
}

export interface PlaceCall {
  /** The meeting's dial-in number. */
  to: string;
  /** The receptionist's own number. */
  from: string;
  /** Where the carrier asks what to do once the call is answered. */
  answerUrl: string;
  /** Where the carrier reports that the call is over, or never started. */
  statusUrl: string;
  ringSeconds: number;
  /** The carrier ends the call after this long, whatever happens to this process. */
  limitSeconds: number;
}

export interface MeetingDialer {
  /** Starts the call and gives the carrier's id of it. */
  place(call: PlaceCall): Promise<string>;
  /** Ends a call. A call that is over already is no failure. */
  hangUp(callSid: string): Promise<void>;
  /** Gives a call in progress a new time limit, counted from its start. */
  extend(callSid: string, limitSeconds: number): Promise<void>;
}

const CALL_SID = /^[A-Za-z0-9_-]{1,64}$/;

export function createMeetingDialer(account: MeetingDialAccount): MeetingDialer {
  const client = async () => {
    const credentials = await account.credentials();
    if (credentials === undefined) throw new MeetingDialError('The carrier account is not set up.');
    return twilio(credentials.accountSid.reveal(), credentials.authToken.reveal(), {
      autoRetry: false,
      ...(account.httpClient ? { httpClient: account.httpClient as never } : {}),
    });
  };
  /** Runs one request; every failure leaves as Cardea's own words. */
  const request = async <T>(what: string, run: (sdk: Awaited<ReturnType<typeof client>>) => Promise<T>): Promise<T> => {
    try {
      return await run(await client());
    } catch (error) {
      if (error instanceof MeetingDialError) throw error;
      const status = (error as { status?: unknown } | null)?.status;
      throw new MeetingDialError(
        `The carrier did not ${what}${typeof status === 'number' ? ` (HTTP ${status})` : ''}.`,
      );
    }
  };

  return {
    place: (call) =>
      request('start the call to the meeting', async (sdk) => {
        const placed = await sdk.calls.create({
          to: call.to,
          from: call.from,
          url: call.answerUrl,
          method: 'POST',
          timeout: call.ringSeconds,
          timeLimit: call.limitSeconds,
          statusCallback: call.statusUrl,
          statusCallbackMethod: 'POST',
          statusCallbackEvent: ['completed'],
        });
        if (typeof placed.sid !== 'string' || !CALL_SID.test(placed.sid)) {
          throw new MeetingDialError('The carrier started a call without a usable id.');
        }
        return placed.sid;
      }),
    hangUp: (callSid) =>
      request('end the call to the meeting', async (sdk) => {
        try {
          await sdk.calls(callSid).update({ status: 'completed' });
        } catch (error) {
          // The call is over, or the carrier forgot it: that is what was asked for.
          const { status, code } = (error ?? {}) as { status?: unknown; code?: unknown };
          if (status !== 404 && code !== 21220) throw error;
        }
      }),
    extend: (callSid, limitSeconds) =>
      request('lengthen the call to the meeting', async (sdk) => {
        await sdk.calls(callSid).update({ timeLimit: limitSeconds });
      }),
  };
}
