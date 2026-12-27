/**
 * The name the caller's number is listed under (CNAM, PANT-3641), as the carrier sent it on a callback whose
 * signature was checked: Plivo's `cnam_lookup_result`, Twilio's `CallerName`. It is outside text from a
 * carrier's database, so it is kept as untrusted data for the operator only. It is never proof of who is
 * calling, never unlocks anything and never reaches the conversation, so the receptionist cannot say it.
 */

/** A listed name is at most 15 characters in the US database; a little room for carriers that pad it. */
export const LISTED_NAME_MAX = 40;

/** The listed name in `raw`, on one line and capped; undefined when there is none worth showing. */
export function listedNameOf(raw: string | null | undefined): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  const text = [
    ...raw
      .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim(),
  ]
    .slice(0, LISTED_NAME_MAX)
    .join('')
    .trim();
  // Carriers send placeholders for "nothing found": an empty value, digits only (the number itself) or these.
  if (text === '' || /^[+\d\s()-]+$/.test(text) || /^(unknown|unavailable|null|none|n\/a)$/i.test(text)) {
    return undefined;
  }
  return text;
}
