// The caller's email address in a booking: written the way it is said on a phone, and confirmed by the
// caller's own words. The model only passes on what it heard; a wrong address would send somebody else
// the name and time of a meeting, so code decides whether it was confirmed.
import { z } from 'zod';

const address = z.email().max(254);

/** The address in what the model noted ("Alex at example dot com"), or undefined when it is not one. */
export function emailFrom(noted: string): string | undefined {
  const text = noted
    .trim()
    .toLowerCase()
    .replace(/\s+(?:at|\(at\))\s+/g, '@')
    .replace(/\s+(?:dot|point)\s+/g, '.')
    .replace(/\s+(?:dash|hyphen|minus)\s+/g, '-')
    .replace(/\s+underscore\s+/g, '_')
    .replace(/\s+/g, '');
  return address.safeParse(text).success ? text : undefined;
}

const NO = /\b(?:no|nope|not|wrong|incorrect|isn'?t|but|except|instead|actually)\b/i;
const YES = /\b(?:yes|yeah|yep|yup|correct|right|exactly|sure|ok|okay)\b/i;

/** The caller's answer to an address read back to them. Anything but a plain yes or no is undefined. */
export function yesOrNo(line: string): 'yes' | 'no' | undefined {
  const said = line.replace(/[’‘]/g, "'");
  if (NO.test(said)) return 'no';
  return YES.test(said) ? 'yes' : undefined;
}

/** Whether the answer to "what address should I use?" is that there is none to give. */
export function givesNone(line: string): boolean {
  const said = line.replace(/[’‘]/g, "'");
  return !/@|\bat\b/i.test(said) && /\b(?:no|nope|not|none|don'?t|without|skip)\b/i.test(said);
}
