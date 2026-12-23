// A partner's one-pager, read into the contact that waits for the operator (PANT-3325, PANT-3315 part 2).
// Someone who wants to partner is asked for a one-pager; what it says about them goes into the held
// contact as `untrusted.networking`: what they do, who they serve, the referrals they give or want. Fixed
// rules over the page's own lines, no model, the same reading as a knowledge draft (PANT-3284): every
// field is the page's words and nothing else. A line that talks to an assistant instead of about the
// company is left out and counted. The page is data and nothing in it is followed (D38).
import type { UntrustedContact } from '../contracts/contacts-sink.js';
import { capped, proposeEntries, TO_AN_ASSISTANT } from '../knowledge/draft.js';
import type { PageFormat } from '../knowledge/page.js';
import { pageLines } from '../knowledge/page-lines.js';

const FIELD_MAX = 500;
const REFERRAL_LINES_MAX = 3;

/** A line about referrals or partnering: what they give, want or pay. */
const REFERRAL =
  /\b(referr(al|als|ed|ing)|refers?|partner(s|ship|ships|ing)?|introductions?|commission|finder'?s fee|revenue share|rev[- ]share|white[- ]label)\b/i;

export type OnePagerNetworking = NonNullable<UntrustedContact['networking']>;

export interface ReadOnePager {
  /** Empty when the page says none of the three. */
  networking: OnePagerNetworking;
  /** Lines left out because they talk to an assistant. */
  leftOut: number;
}

/** What a one-pager says about its author, in its own words. */
export function networkingFromOnePager(text: string, format: PageFormat): ReadOnePager {
  const { entries, leftOut } = proposeEntries(text, format);
  const first = (topic: string) => entries.find((entry) => entry.topic === topic)?.body;
  const offers = entries.filter((entry) => entry.topic === 'offer').map((entry) => entry.title);
  const whatTheyDo = first('company') ?? (offers.length > 0 ? offers.join('; ') : undefined);
  const whoTheyServe = first('audience');
  const referral = pageLines(text, format)
    .filter(
      (line) =>
        (line.kind === 'text' || line.kind === 'item') && !TO_AN_ASSISTANT.test(line.text) && REFERRAL.test(line.text),
    )
    .slice(0, REFERRAL_LINES_MAX)
    .map((line) => line.text);
  const fields = {
    whatTheyDo,
    whoTheyServe,
    referralFit: referral.length > 0 ? referral.join(' ') : undefined,
  };
  const networking: OnePagerNetworking = {};
  for (const [key, value] of Object.entries(fields) as [keyof OnePagerNetworking, string | undefined][]) {
    const kept = value === undefined ? '' : capped(value.trim(), FIELD_MAX);
    if (kept !== '') networking[key] = kept;
  }
  return { networking, leftOut };
}
