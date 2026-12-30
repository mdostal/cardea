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
  /** Spoken by the carrier itself when speech recognition or synthesis failed, before it hangs up. */
  speechFailure: string;
}

export const NEVER_SILENT_LINES: NeverSilentLines = Object.freeze({
  empty: 'Sorry, I lost my words there. Could you say that again?',
  farewell: 'Thank you for calling. Goodbye.',
  failure: 'Sorry, something went wrong on my side, so I have to end this call. Please call again.',
  speechFailure: 'Sorry, I cannot hear or speak properly right now. Please call again in a moment. Goodbye.',
});

/**
 * What is said before a conversation closes that had no line of its own (PANT-4143): an end from outside a turn is
 * no silent hang-up either. A put-through needs none; the ringing says it.
 */
export function closingWords(
  outcome: { readonly finalLine?: string; readonly action: { readonly type: string } } | undefined,
  farewell: string = NEVER_SILENT_LINES.farewell,
): string[] {
  // Empty: the goodbye was said already.
  if (outcome?.finalLine !== undefined) return outcome.finalLine === '' ? [] : [outcome.finalLine];
  return outcome?.action.type === 'forward' ? [] : [farewell];
}

/**
 * What a person says while they think, for the rare turn that really takes long (PANT-3610): said once in that turn,
 * another one each time. An ordinary pause gets none: a line there only lands on top of the answer.
 */
export const WAIT_LINES: readonly string[] = Object.freeze([
  'Hm, let me think about that for a second.',
  'Okay, bear with me a second.',
  'Let me see.',
  'Right, give me a second to think that through.',
]);

/** How long a turn may run before the caller hears a wait line. Well under the model timeout. */
export const WAIT_LINE_AFTER_MS = 6000;

/** The wait lines of one conversation. */
export interface WaitLines {
  /** How long this turn may run before its line: twice `ms` right after a turn that had one. Call it once a turn. */
  after(ms: number): number;
  /** The line to say now, never the one said last. */
  next(): string;
}

export function waitLines(): WaitLines {
  let said = 0;
  let lastTurnWaited = false;
  return {
    after(ms) {
      const wait = lastTurnWaited ? 2 * ms : ms;
      lastTurnWaited = false;
      return wait;
    },
    next() {
      lastTurnWaited = true;
      return WAIT_LINES[said++ % WAIT_LINES.length] as string;
    },
  };
}
