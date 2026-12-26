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

const SUMMARY_LINE_MAX = 300;

/** A line that names a price: an amount, a rate, a fee or a commission. */
const COST =
  /([$€£]\s?\d|\d\s?(usd|eur|gbp)\b|\d\s?[€$£]|\d+(\.\d+)?\s?%|\b(price[sd]?|pricing|fees?|costs?|per (month|year|seat|user|lead|hour)|monthly|annual(ly)?|subscription|commission|retainer)\b)/i;

/** Terms an operator wants to see before saying yes; each names what it flags. */
const RED_FLAGS: readonly [string, RegExp][] = [
  ['money up front', /\b(up[- ]?front|in advance|setup fee|set-up fee|onboarding fee|deposit|pay before)\b/i],
  ['renews by itself', /\b(auto(matic(ally)?)?[- ]?renew(s|al|ed|ing)?|renews? automatically|rolling contract)\b/i],
  ['exclusivity', /\b(exclusiv(e|ity)|sole (provider|partner)|non[- ]compete)\b/i],
  [
    'a long or minimum term',
    /\b(minimum (term|commitment|contract|spend|of \d+)|\d+[- ](month|year)s? (minimum|contract|commitment|term)|lock[- ]?in|multi[- ]year)\b/i,
  ],
  ['a fee to leave', /\b(cancell?ation (fee|charge|penalty)|early termination|exit fee|penalt(y|ies))\b/i],
  ['guaranteed results', /\b(guarantee[ds]?|100% (results|success)|risk[- ]free)\b/i],
];

export interface OnePagerSummary {
  /** What they offer, in the page's words. */
  what?: string;
  /** What it costs, in the page's words. */
  cost?: string;
  /** What the page's terms flag, never the page's words. */
  redFlags: string[];
}

/**
 * A seller's or would-be partner's one-pager in three lines (PANT-3540): what they offer, what it costs and the
 * terms worth a look before a yes. Fixed rules, no model. The red flags are the operator's alone: they go in the
 * held contact, never to the person who sent the page or to the receptionist.
 */
export function onePagerSummary(text: string, format: PageFormat): OnePagerSummary {
  // Sentence by sentence: a paragraph runs its lines together, and one line to an assistant leaves out only itself.
  const lines = pageLines(text, format)
    .filter((line) => line.kind !== 'heading')
    .flatMap((line) => line.text.split(/(?<=[.!?])\s+/))
    .map((line) => line.trim())
    .filter((line) => line !== '' && !TO_AN_ASSISTANT.test(line));
  const { networking } = networkingFromOnePager(text, format);
  const what =
    networking.whatTheyDo !== undefined && !COST.test(networking.whatTheyDo)
      ? networking.whatTheyDo
      : lines.find((line) => !COST.test(line));
  const cost = lines.filter((line) => COST.test(line)).slice(0, 2);
  const all = lines.join('\n');
  return {
    ...(what === undefined ? {} : { what: capped(what, SUMMARY_LINE_MAX) }),
    ...(cost.length === 0 ? {} : { cost: capped(cost.join(' '), SUMMARY_LINE_MAX) }),
    redFlags: RED_FLAGS.filter(([, flag]) => flag.test(all)).map(([name]) => name),
  };
}

/** The three lines filed with the contact. */
export function onePagerSummaryLines(summary: OnePagerSummary): string {
  return [
    `What: ${summary.what ?? 'the page does not say.'}`,
    `Cost: ${summary.cost ?? 'the page does not say.'}`,
    `Red flags: ${summary.redFlags.length === 0 ? 'none found.' : `${summary.redFlags.join(', ')}.`}`,
  ].join('\n');
}
