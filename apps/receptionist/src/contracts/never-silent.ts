// The caller is never left in silence (PANT-2780): every end, failure and pause speaks one of these
// fixed lines first. None of them is model-written, and nothing the caller says changes them.

/** The fixed lines a runtime or channel speaks when nothing else would be said. */
export interface NeverSilentLines {
  /** In place of a reply that had no words in it; the conversation goes on. */
  empty: string;
  /** In place of an empty reply that ends the conversation with nothing left to do. */
  farewell: string;
  /** Before the call ends because a turn failed outright. */
  failure: string;
  /** While the model takes longer than `WAIT_LINE_AFTER_MS` to answer. */
  wait: string;
  /** Spoken by the carrier itself when speech recognition or synthesis failed, before it hangs up. */
  speechFailure: string;
}

export const NEVER_SILENT_LINES: NeverSilentLines = Object.freeze({
  empty: 'Sorry, I lost my words there. Could you say that again?',
  farewell: 'Thank you for calling. Goodbye.',
  failure: 'Sorry, something went wrong on my side, so I have to end this call. Please call again.',
  wait: 'One moment, please.',
  speechFailure: 'Sorry, I cannot hear or speak properly right now. Please call again in a moment. Goodbye.',
});

/** How long a turn may run before the caller hears the wait line. Well under the model timeout. */
export const WAIT_LINE_AFTER_MS = 2500;
