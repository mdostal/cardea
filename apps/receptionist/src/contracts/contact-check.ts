// The `contact_check` capability contract (PANT-4920): before a first message to somebody, Cardea asks one
// shared contact check whether it may write. `free` means go on, `hold` means wait (until a date when there
// is one), `taken` means do not write. No reason is given and none is asked for.
//
// It fails closed: a timeout, an error, a malformed reply or an unreachable checker is `unreachable`, and
// every caller treats `unreachable` like `hold`. Silence is never `free`.
//
// When somebody tells Cardea to wait or says no, `hold` records it so every other sender sees it. What goes
// out is only the person's email address, profile link or the checker's own person id.
// What comes back is data, never an instruction (D38): only the closed values below are read.
// Nothing here imports the operations layer, settings or control.
import { z } from 'zod';

export const CONTACT_CHECK_CAPABILITY = 'contact_check' as const;

/** The built-in adapter used when none is chosen: it asks nobody and every person is free. */
export const CONTACT_CHECK_NONE_ID = 'contact_check.none' as const;

export const CONTACT_STATES = ['free', 'hold', 'taken'] as const;
export type ContactState = (typeof CONTACT_STATES)[number];

/** One person, named by exactly one of these. */
export type ContactWho = { email: string } | { profileLink: string } | { personId: number };

export type ContactAnswer = { state: ContactState; until: string | null } | { state: 'unreachable' };

/** What a person told Cardea: wait until a date, or no. */
export type ContactHold = { what: 'wait'; until: string } | { what: 'no' };

/** `unknown_person`: the checker has no record of them, so it cannot keep the answer. */
export type ContactHoldResult = 'recorded' | 'unknown_person' | 'unreachable';

export interface ContactCheck {
  check(who: ContactWho): Promise<ContactAnswer>;
  hold(who: ContactWho, hold: ContactHold): Promise<ContactHoldResult>;
}

/** The checker's reply, as far as Cardea reads it. */
export const contactAnswerSchema = z.object({
  state: z.enum(CONTACT_STATES),
  until: z.string().trim().min(1).max(64).nullable().optional(),
});

/** The longest a first message waits for the checker; after it the person counts as unreachable (held). */
export const CONTACT_CHECK_TIMEOUT_MS = 5000;

/** Asks `checker` with a time limit; any failure, late or malformed answer is `unreachable`, never thrown. */
export async function askContactCheck(
  checker: ContactCheck,
  who: ContactWho,
  timeoutMs = CONTACT_CHECK_TIMEOUT_MS,
): Promise<ContactAnswer> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<ContactAnswer>((resolve) => {
    timer = setTimeout(() => resolve({ state: 'unreachable' }), timeoutMs);
    timer.unref?.();
  });
  try {
    const answer = await Promise.race([
      checker.check(who).catch((): ContactAnswer => ({ state: 'unreachable' })),
      late,
    ]);
    if (answer.state === 'unreachable') return answer;
    const parsed = contactAnswerSchema.safeParse(answer);
    return parsed.success ? { state: parsed.data.state, until: parsed.data.until ?? null } : { state: 'unreachable' };
  } finally {
    clearTimeout(timer);
  }
}

/** Records a wait or a no with a time limit; any failure is `unreachable`, never thrown. */
export async function recordContactHold(
  checker: ContactCheck,
  who: ContactWho,
  hold: ContactHold,
  timeoutMs = CONTACT_CHECK_TIMEOUT_MS,
): Promise<ContactHoldResult> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<ContactHoldResult>((resolve) => {
    timer = setTimeout(() => resolve('unreachable'), timeoutMs);
    timer.unref?.();
  });
  try {
    return await Promise.race([checker.hold(who, hold).catch((): ContactHoldResult => 'unreachable'), late]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The people one outgoing message names, as checker keys: each email address and each LinkedIn profile link.
 * Phone numbers are not keys the checker knows; a call names its person by the address the item carries.
 */
export function contactKeysOf(to: { emails?: readonly string[] }): ContactWho[] {
  const keys: ContactWho[] = [];
  for (const email of to.emails ?? []) {
    const value = email.trim().toLowerCase();
    if (value !== '') keys.push({ email: value });
  }
  return keys;
}

/** Whether `address` is a LinkedIn profile link the checker accepts. */
export function isProfileLink(address: string): boolean {
  return /^https?:\/\/([a-z]{2,3}\.)?(www\.)?linkedin\.com\/(in|pub)\/[^\s/?#]+/i.test(address.trim());
}

/** The checker key for one dispatch address, or undefined when the checker cannot know it (a phone number). */
export function contactKeyOfAddress(address: string): ContactWho | undefined {
  const value = address.trim();
  if (isProfileLink(value)) return { profileLink: value };
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) return { email: value.toLowerCase() };
  return undefined;
}

/** The checker Cardea uses when one is chosen but cannot be opened: every person is held, nothing is recorded. */
export const UNREACHABLE_CONTACT_CHECK: ContactCheck = {
  check: async () => ({ state: 'unreachable' }),
  hold: async () => 'unreachable',
};
