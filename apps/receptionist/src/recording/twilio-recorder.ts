// Audio recording on the phone path (s1-recording-minimum, D26): Twilio's call recording service,
// driven through the `twilio` SDK. Cardea holds no audio: the carrier records the call and keeps the
// recording under the operator's own account; Cardea keeps the recording's id with the call record.
//
// The API, as pinned (twilio 6.4.0) and read on 2026-12-12 at
//   https://www.twilio.com/docs/voice/api/recording
//   start  calls(callSid).recordings.create({ recordingChannels: 'dual', recordingTrack: 'both' })
//          POST /2010-04-01/Accounts/{sid}/Calls/{callSid}/Recordings.json; the answer's `sid` (RE…)
//          is the recording id. `dual` keeps the caller and the receptionist on separate channels.
//   stop   calls(callSid).recordings(recordingSid).update({ status: 'stopped' })
//          POST …/Calls/{callSid}/Recordings/{recordingSid}.json; ends the recording at once.
//   delete recordings(recordingSid).remove()
//          DELETE /2010-04-01/Accounts/{sid}/Recordings/{recordingSid}.json; the audio is gone for good.
// NOT VERIFIED ON A LIVE CALL: the pages say nothing about starting a recording this way while the
// call is inside <Connect><ConversationRelay>. The story's manual check settles it; if the carrier
// refuses, `start` fails, the call keeps a transcript only and the call record says so.
// Recording is billed by the carrier per recorded minute, with storage billed separately.
//
// The credentials are revealed only here, to hand them to the SDK, and every failure becomes a
// `CallRecorderError` whose message Cardea writes itself, so neither reaches a message or a log.
import type { Secret } from '@cardea/conversation';
import twilio from 'twilio';
import type { TwilioHttpClient } from '../adapters/numbers/twilio/client.js';
import type { CallRecorder } from './host.js';

export type CallRecorderErrorKind = 'not_configured' | 'invalid' | 'refused' | 'unavailable';

/** A carrier recording failure. The message names no credential and quotes nothing the carrier sent. */
export class CallRecorderError extends Error {
  override readonly name = 'CallRecorderError';
  constructor(
    readonly kind: CallRecorderErrorKind,
    message: string,
  ) {
    super(message);
  }
}

export interface TwilioRecorderDeps {
  /** The carrier account, read at the moment of each request; undefined when it is not set up. */
  credentials(): Promise<{ accountSid: Secret; authToken: Secret } | undefined>;
  /** Test seam: the SDK's HTTP client. */
  httpClient?: TwilioHttpClient;
}

// The carrier's ids as this module accepts them: they go into a request path.
const CALL_SID = /^[A-Za-z0-9_-]{1,64}$/;
const RECORDING_SID = /^[A-Za-z0-9]{1,64}$/;

function failure(operation: 'start' | 'stop' | 'delete', error: unknown): CallRecorderError {
  if (error instanceof CallRecorderError) return error;
  const status = (error as { status?: unknown } | null)?.status;
  const refused = typeof status === 'number' && status >= 400 && status < 500;
  return new CallRecorderError(
    refused ? 'refused' : 'unavailable',
    refused
      ? `The carrier refused to ${operation} the call recording (HTTP ${status}).`
      : `The carrier could not be reached to ${operation} the call recording.`,
  );
}

/** A `CallRecorder` over Twilio. The channel's reference of a call is the carrier's call id. */
export function createTwilioRecorder(deps: TwilioRecorderDeps): CallRecorder {
  const client = async () => {
    const credentials = await deps.credentials();
    if (credentials === undefined) {
      throw new CallRecorderError('not_configured', 'The carrier account is not set up, so audio cannot be recorded.');
    }
    return twilio(credentials.accountSid.reveal(), credentials.authToken.reveal(), {
      autoRetry: false,
      ...(deps.httpClient ? { httpClient: deps.httpClient as never } : {}),
    });
  };

  return {
    async start(callSid) {
      if (!CALL_SID.test(callSid)) throw new CallRecorderError('invalid', 'That is not a carrier call id.');
      try {
        const sdk = await client();
        const recording = await sdk
          .calls(callSid)
          .recordings.create({ recordingChannels: 'dual', recordingTrack: 'both' });
        if (typeof recording.sid !== 'string' || !RECORDING_SID.test(recording.sid)) {
          throw new CallRecorderError('unavailable', 'The carrier started a recording without a usable id.');
        }
        return { recordingId: recording.sid };
      } catch (error) {
        throw failure('start', error);
      }
    },
    async stop(callSid, recordingId) {
      if (!CALL_SID.test(callSid) || !RECORDING_SID.test(recordingId)) {
        throw new CallRecorderError('invalid', 'That is not a carrier recording id.');
      }
      try {
        const sdk = await client();
        await sdk.calls(callSid).recordings(recordingId).update({ status: 'stopped' });
      } catch (error) {
        // Gone already: the call ended, and its recording with it.
        if ((error as { status?: unknown } | null)?.status === 404) return;
        throw failure('stop', error);
      }
    },
    async delete(recordingId) {
      if (!RECORDING_SID.test(recordingId)) {
        throw new CallRecorderError('invalid', 'That is not a carrier recording id.');
      }
      try {
        await (await client()).recordings(recordingId).remove();
      } catch (error) {
        // Deleted before, by an earlier run or in the carrier's console.
        if ((error as { status?: unknown } | null)?.status === 404) return;
        throw failure('delete', error);
      }
    },
  };
}
