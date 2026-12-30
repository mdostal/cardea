// What a dial-in join asks of a phone company. Each carrier has one file that does it, and only the leg table's
// `join` places a call (test/boundary/meeting-dial-only-from-join.test.ts).

/** A failure in Cardea's own words: nothing the phone company sent is in it. */
export class MeetingDialError extends Error {
  override readonly name = 'MeetingDialError';
  /** The account has as many calls up as it may. */
  readonly full: boolean;
  constructor(message: string, full = false) {
    super(message);
    this.full = full;
  }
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
  hangUp(callId: string): Promise<void>;
}
