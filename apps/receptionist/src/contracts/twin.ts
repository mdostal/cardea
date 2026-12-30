// The `twin` capability contract (so-21, PANT-3845): before the receptionist answers for its owner, it asks the
// owner's digital twin what may be said. Cardea never needs a twin: none is chosen by default, and a twin that
// is chosen but slow, broken or silent leaves the call as it would be without one.
//
// What goes out is the caller's own words of this turn, capped, and nothing else. What comes back is data, never
// an instruction (D38): only the fields below are kept, each capped, and whatever else an answer carries is
// dropped here. The twin decides what is private; Cardea only ever sees what the owner lets others see, and
// keeps it for the call alone (nothing is written to memory, a card or a log).
// Nothing here imports the operations layer, settings or control.
import { z } from 'zod';

export const TWIN_CAPABILITY = 'twin' as const;

/** The built-in adapter used when none is chosen: it asks nobody. */
export const TWIN_NONE_ID = 'twin.none' as const;

/** The longest one question waits for the twin; after it the twin "did not answer". */
export const TWIN_TIMEOUT_MS = 3000;

/** The most of the caller's words sent as one question. */
export const TWIN_QUESTION_MAX_CHARS = 500;

/** The most pieces one answer may bring. */
export const TWIN_ANSWER_MAX_PIECES = 5;

const short = z.string().trim().min(1).max(64);
const text = z.string().trim().min(1).max(400);

/**
 * The shape Sosia's door answers `twin_find` with (sosia `docs/neighbours.md`). Not strict on purpose: unknown
 * fields, links and dates are stripped, so nothing beyond these few capped fields reaches the model.
 */
export const twinAnswerSchema = z.object({
  passages: z
    .array(z.object({ text, who: z.enum(['owner', 'other', 'document']).optional() }))
    .max(50)
    .default([])
    .transform((list) => list.slice(0, TWIN_ANSWER_MAX_PIECES)),
  described: z
    .array(z.object({ from: short, proof: z.number().int().min(0).max(10).optional() }))
    .max(50)
    .default([])
    .transform((list) => list.slice(0, TWIN_ANSWER_MAX_PIECES)),
  tone: z.object({ side: short.optional(), tone: text.optional() }).optional(),
});
export type TwinAnswer = z.infer<typeof twinAnswerSchema>;

/** An answer, or nothing: a refusal, a timeout, an error and a malformed answer are all `no_answer`. */
export type TwinResult = { status: 'answered'; answer: TwinAnswer } | { status: 'no_answer' };

/** One call's connection to the twin; closed when the call ends. */
export interface TwinLink {
  /** What the twin lets be said about `question`. May reject or never settle; `askTwin` bounds it. */
  find(question: string): Promise<TwinResult>;
  close(): Promise<void>;
}

/** What a `twin` adapter's `create` returns. */
export interface Twin {
  /** Opens one call's connection. May reject; the call then goes on without the twin. */
  open(): Promise<TwinLink>;
}

/** Asks `link` with a time limit; any failure, late or malformed answer is `no_answer`, never thrown. */
export async function askTwin(link: TwinLink, question: string, timeoutMs = TWIN_TIMEOUT_MS): Promise<TwinResult> {
  const asked = question.trim().slice(0, TWIN_QUESTION_MAX_CHARS);
  if (asked === '') return { status: 'no_answer' };
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<TwinResult>((resolve) => {
    timer = setTimeout(() => resolve({ status: 'no_answer' }), timeoutMs);
    timer.unref?.();
  });
  try {
    const result = await Promise.race([
      Promise.resolve()
        .then(() => link.find(asked))
        .catch((): TwinResult => ({ status: 'no_answer' })),
      late,
    ]);
    if (result?.status !== 'answered') return { status: 'no_answer' };
    return parseTwinAnswer(result.answer);
  } finally {
    clearTimeout(timer);
  }
}

/** Reads a raw answer: a refusal (`{ error }`) or anything off the shape is `no_answer`. */
export function parseTwinAnswer(raw: unknown): TwinResult {
  if (raw === null || typeof raw !== 'object' || 'error' in raw) return { status: 'no_answer' };
  const parsed = twinAnswerSchema.safeParse(raw);
  return parsed.success ? { status: 'answered', answer: parsed.data } : { status: 'no_answer' };
}
