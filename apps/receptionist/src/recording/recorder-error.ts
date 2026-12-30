export type CallRecorderErrorKind =
  | 'not_configured'
  | 'invalid'
  | 'refused'
  | 'unavailable'
  /** The carrier has not handed the file over yet. */
  | 'not_ready'
  /** The carrier never had the file, or lost it. */
  | 'missing';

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
