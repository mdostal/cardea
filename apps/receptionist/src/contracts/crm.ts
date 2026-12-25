// The `crm` capability contract (s21-crm-gigradar, PANT-3406, D87): a read-only question to a pipeline the
// operator already keeps, asked once per booking or mail thread for the value rating. Cardea builds no CRM:
// it reads one suggestion and treats it as one capped source among four (plan section 5).
//
// What goes out is the least that names the item: the contact's email address, its domain and the booking's
// event type. Never a transcript, a calendar, a note, a key or anything the guest wrote.
//
// What comes back is data, never an instruction (D38). The rating and the outcome are closed values checked
// here; the role and the assistant are names checked against the role rules by the caller; every note and
// ref is untrusted text, shown quoted to the operator under `untrusted` and never read for points.
// Nothing here imports the operations layer, settings or control.
import { z } from 'zod';

export const CRM_CAPABILITY = 'crm' as const;

/** The built-in adapter used when none is chosen: it asks nobody. */
export const CRM_NONE_ID = 'crm.none' as const;

/** The outcomes a CRM may suggest. Only the thresholds or an operator's rule make one count. */
export const CRM_OUTCOMES = ['operator', 'together', 'assistant', 'decline_hold'] as const;
export type CrmOutcome = (typeof CRM_OUTCOMES)[number];

/** What Cardea asks: one person or domain, and the event type of a booking. */
export interface CrmQuery {
  /** The contact's address, lower case; null when the item has none. */
  email: string | null;
  /** The address's domain, lower case; null when there is no address. */
  domain: string | null;
  /** The booking's event type id; null for a mail thread. */
  eventType: string | null;
}

const name = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[a-z0-9][a-z0-9-]*$/);
const text = z.string().trim().min(1).max(400);

/** The agreed answer shape (plan decision 5: the GigRadar side follows it; tests use a fake that does). */
export const crmAnswerSchema = z.object({
  rating: z.number().int().min(0).max(100),
  outcome: z.enum(CRM_OUTCOMES).nullable().optional(),
  role: name.nullable().optional(),
  assistant: name.nullable().optional(),
  reasons: z.array(text).max(10).default([]),
  refs: z.array(text).max(10).default([]),
});
export type CrmAnswer = z.infer<typeof crmAnswerSchema>;

/** A suggestion, or nothing: a timeout, an error and a malformed answer are all `no_answer`. */
export type CrmResult = { status: 'answered'; answer: CrmAnswer } | { status: 'no_answer' } | { status: 'none' };

export interface Crm {
  suggest(query: CrmQuery): Promise<CrmResult>;
}

/** The longest a rating waits for a CRM; after it the CRM "did not answer". */
export const CRM_TIMEOUT_MS = 5000;

/** Asks `crm` with a time limit; any failure, late or malformed answer is `no_answer`, never thrown. */
export async function askCrm(crm: Crm | undefined, query: CrmQuery, timeoutMs = CRM_TIMEOUT_MS): Promise<CrmResult> {
  if (crm === undefined) return { status: 'none' };
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<CrmResult>((resolve) => {
    timer = setTimeout(() => resolve({ status: 'no_answer' }), timeoutMs);
    timer.unref?.();
  });
  try {
    const result = await Promise.race([crm.suggest(query).catch((): CrmResult => ({ status: 'no_answer' })), late]);
    if (result.status !== 'answered') return result;
    const parsed = crmAnswerSchema.safeParse(result.answer);
    return parsed.success ? { status: 'answered', answer: parsed.data } : { status: 'no_answer' };
  } finally {
    clearTimeout(timer);
  }
}
