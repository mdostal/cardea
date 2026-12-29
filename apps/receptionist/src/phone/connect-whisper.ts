// Connecting a fit caller to the operator's phone (s11-one-phone, D74). The operator hears a short
// whisper first, "A call from <name> with <company> about <reason>; press 1 to take it.", and only their own key 1
// joins the call. Name, company and reason are the caller's own words: data spoken back to the operator,
// never parsed for keys or instructions, never markup. A decline or no answer ends in a message.

/** The one key that joins the operator to the caller. */
export const JOIN_KEY = '1';

/** The longest name, company and reason the whisper speaks, so it stays short. */
export const WHISPER_NAME_MAX = 40;
export const WHISPER_COMPANY_MAX = 40;
export const WHISPER_REASON_MAX = 120;

/** What the caller said, as the conversation kept it. Untrusted. */
export interface CallerStated {
  name?: string | undefined;
  company?: string | undefined;
  reason?: string | undefined;
}

/**
 * The caller's words, made safe to speak: control characters and markup characters dropped, space
 * collapsed, an apostrophe inside a word kept, a closing stop dropped, capped at a word boundary. What is left is read aloud as it is; nothing interprets it.
 */
export function spokenFact(text: string | undefined, max: number): string | undefined {
  if (text === undefined) return undefined;
  const cleaned = text
    .normalize('NFKC')
    .replace(/[\p{Cc}\p{Cf}]/gu, ' ')
    .replace(/(\p{L})['’](?=\p{L})/gu, '$1’')
    .replace(/[<>&"'`{}[\]\\|*#_=~^$]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[\s.,;:!]+$/u, '');
  if (cleaned === '') return undefined;
  if (cleaned.length <= max) return cleaned;
  const cut = cleaned.slice(0, max);
  const space = cut.lastIndexOf(' ');
  return (space > max / 2 ? cut.slice(0, space) : cut).trim();
}

/** The whisper the operator hears before joining. Fixed template; only the three facts vary. */
export const whisperLine = (stated: CallerStated | undefined): string =>
  `A call from ${whoAndWhy(stated)}; press ${JOIN_KEY} to take it.`;

/** The same on a call of Cardea's own (PANT-4151), where it can be passed on. The keys come after the caller's words. */
export const offerLine = (stated: CallerStated | undefined): string =>
  `Call from ${whoAndWhy(stated)}. Press ${JOIN_KEY} to take it, or 2 to pass.`;

function whoAndWhy(stated: CallerStated | undefined): string {
  const name = spokenFact(stated?.name, WHISPER_NAME_MAX) ?? 'a caller';
  const company = spokenFact(stated?.company, WHISPER_COMPANY_MAX);
  const reason = spokenFact(stated?.reason, WHISPER_REASON_MAX);
  const from = company === undefined || company === name ? name : `${name} with ${company}`;
  return `${from}${reason === undefined ? '' : ` about ${reason}`}`;
}

/**
 * Which carriers show the operator the caller's own number on a connected call, and how
 * (s11-one-phone). Recorded from the carriers' documentation; not yet confirmed on a live call
 * unless the PR's live run says so.
 */
export const CALLER_ID_KEPT: Readonly<Record<string, { kept: boolean; how: string }>> = {
  'channel.phone-twilio': {
    kept: true,
    how: "<Dial> without callerId presents the inbound caller's number (Twilio allows it on a call it received).",
  },
  'channel.phone-plivo': {
    kept: true,
    how: "<Dial> without callerId presents the A-leg caller's number (Plivo Dial default). A phone rung on a call of Cardea's own (PANT-4151) shows Cardea's line instead, and hears who calls.",
  },
};
