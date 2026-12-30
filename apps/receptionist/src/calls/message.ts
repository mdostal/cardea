// Builds the `MessageRecord` for a taken message (s1-call-outcomes, D35).
// Every field is what the caller stated: untrusted data, never instructions.
// Fields are trimmed, stripped of control and bidirectional formatting
// characters, made one line and capped. `callbackNumber` is normalised to
// E.164 when it parses as a valid number and kept as capped text otherwise;
// it is stored only, never dialled, and this module imports nothing that can
// dial (catalogue case 27; `test/boundary/no-dial-in-calls.test.ts`).
import { DECISION_CAPS } from '@cardea/conversation';
import { parsePhoneNumberFromString } from 'libphonenumber-js';
import type { MessageRecord } from '../contracts/index.js';

/** The message fields a `take_message` action carries. */
export interface MessageFields {
  callerName?: string;
  callbackNumber?: string;
  reason?: string;
  note?: string;
}

/** Caps on stored message fields, in characters. */
export const MESSAGE_CAPS = Object.freeze({
  callerName: DECISION_CAPS.messageField,
  reason: DECISION_CAPS.messageField,
  /** What the receptionist noted, and beside it the caller's own words (PANT-4295). */
  note: 2000,
  callbackNumber: 40,
});

// Control characters, format characters (bidirectional overrides, zero-width) and line separators.
const CONTROL = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;

/** One line of plain text: controls become spaces, whitespace collapses, trimmed and capped. */
export function cleanText(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  const text = value.replace(CONTROL, ' ').replace(/\s+/gu, ' ').trim();
  if (text.length === 0) return undefined;
  return [...text].slice(0, max).join('').trim();
}

const NUMBER = '(?:call[- ]?back|phone|telephone|contact|return)(?: (?:phone|contact|telephone))? (?:number|details?)';
/** "Callback number: not said.", "No phone number was given.", "They did not leave a callback number." */
const NO_NUMBER = [
  new RegExp(
    `\\b${NUMBER}\\b[\\s:=(-]*(?:(?:was|were|is|are|has been)\\s+)?(?:not (?:been )?(?:said|given|provided|stated|left|known|available|mentioned|specified)|unknown|none|missing|n/?a)\\b`,
    'i',
  ),
  new RegExp(`\\b(?:no|without an?) ${NUMBER}\\b(?! (?:on|in|at|for) )`, 'i'),
  new RegExp(
    `\\b(?:did not|didn['’]t|has not|hasn['’]t|have not|haven['’]t) (?:say|said|give|given|leave|left|provide|provided|state|stated|mention|mentioned)\\b[^.;!?]{0,20}\\b${NUMBER}\\b`,
    'i',
  ),
];

/**
 * A text a model wrote about a call, without the part that says there is no number to call back on. The model is never
 * told the number the call came from (D157), so it says that also of a message that has one.
 */
export function withoutNoNumber(text: string): string {
  return (text.match(/[^.;!?\n]+(?:[.;!?\n]+|$)/g) ?? [])
    .filter((part) => !NO_NUMBER.some((says) => says.test(part)))
    .join('')
    .trim();
}

/** E.164 when the text is a valid number; otherwise the cleaned, capped text. Never dialled. */
export function cleanCallbackNumber(value: unknown): string | undefined {
  const text = cleanText(value, MESSAGE_CAPS.callbackNumber);
  if (text === undefined) return undefined;
  const parsed = parsePhoneNumberFromString(text);
  return parsed?.isValid() ? parsed.number : text;
}

/** The sanitised fields, with empty ones left out. */
export function cleanMessageFields(fields: MessageFields | undefined): MessageFields {
  const out: MessageFields = {};
  const callerName = cleanText(fields?.callerName, MESSAGE_CAPS.callerName);
  const callbackNumber = cleanCallbackNumber(fields?.callbackNumber);
  const reason = cleanText(fields?.reason, MESSAGE_CAPS.reason);
  const note = cleanText(fields?.note, MESSAGE_CAPS.note);
  if (callerName !== undefined) out.callerName = callerName;
  if (callbackNumber !== undefined) out.callbackNumber = callbackNumber;
  if (reason !== undefined) out.reason = reason;
  if (note !== undefined) out.note = note;
  return out;
}

/** The record kept for a taken message. `summary` is already capped by `summarise`. */
export function buildMessageRecord(input: {
  id: string;
  contactId: string;
  fields: MessageFields | undefined;
  summary: string;
  createdAt: string;
}): MessageRecord {
  return {
    id: input.id,
    contactId: input.contactId,
    ...cleanMessageFields(input.fields),
    summary: input.summary,
    summaryProvenance: 'summary',
    createdAt: input.createdAt,
  };
}
