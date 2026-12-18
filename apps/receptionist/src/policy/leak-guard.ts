// The booking-link leak guard (S13.5, PANT-2938, grill G27).
//
// Every outbound text Cardea writes (a reply, a draft, a booking link, a tool output, a dispatch
// outcome) passes `guardOutbound` with the recipient's tier. A static booking page of a higher tier
// than the recipient's is refused: it is replaced with the recipient's own tier page (the outsiders
// page by default) and a refusal is reported, severity 1, for a `policy.refused` event. Cardea's own
// offers (one-use links and discrete times, D6) are not tier pages and pass untouched.
//
// Links are found with or without their scheme, in any case, with `www.` or not, and with zero-width
// characters taken out first. A link spelled out in words ("example dot com") is not found.
import type { ContentPart, GuardContext, GuardVerdict, OutputGuard, ReplyEvent } from '@cardea/conversation';
import {
  BOOKING_TIERS,
  type BookingTier,
  type CalendarPolicy,
  keyCovers,
  linkKey,
  tierRank,
  tiersOf,
} from './schema.js';

/** Where an outbound text was going. */
export const OUTBOUND_SURFACES = ['reply', 'draft', 'booking_link', 'tool_output', 'dispatch_outcome'] as const;
export type OutboundSurface = (typeof OUTBOUND_SURFACES)[number];

/** How serious a refusal is: 1 is a higher-tier page about to reach a lower tier. */
export const POLICY_SEVERITIES = [1, 2, 3] as const;
export type PolicySeverity = (typeof POLICY_SEVERITIES)[number];

/** One refused link: ids and counts only, never the link or the text. */
export interface PolicyRefusal {
  severity: PolicySeverity;
  surface: OutboundSurface;
  recipientTier: BookingTier;
  linkTier: BookingTier;
  /** How many times that tier's pages were in the text. */
  links: number;
}

export interface GuardedText {
  text: string;
  refusals: PolicyRefusal[];
}

/** What a removed link becomes when the recipient's tier has no page of its own. */
export const LINK_REMOVED = '(link removed)';

/** Anything that looks like a web address, with or without its scheme. */
const ADDRESS = /(?:https?:\/\/)?(?:[\p{L}\p{N}-]+\.)+[\p{L}]{2,}(?::\d{1,5})?(?:[/?#][^\s<>"'`()[\]{}]*)?/giu;
const TRAILING = /[.,;:!?]+$/;
// Format characters (zero-width space, joiners, bidirectional marks) hide a link from a plain search.
const FORMAT = /\p{Cf}/gu;

/**
 * The page a recipient of `tier` may be given: their tier's own, else the next lower tier's that
 * has one. Undefined when none has a page.
 */
export function bookingLinkFor(policy: CalendarPolicy, tier: BookingTier): string | undefined {
  for (let rank = tierRank(tier); rank >= 0; rank--) {
    const name = BOOKING_TIERS[rank] as BookingTier;
    const link = policy.booking_tiers[name]?.link;
    if (link !== undefined) return link;
  }
  return undefined;
}

/** The link keys of every tier above `tier`, with the tier they belong to. */
function higherKeys(policy: CalendarPolicy, tier: BookingTier): { tier: BookingTier; key: string }[] {
  return tiersOf(policy)
    .filter(([name]) => tierRank(name) > tierRank(tier))
    .flatMap(([name, t]) =>
      [t.link, ...t.other_links].flatMap((link) => {
        const key = link === undefined ? undefined : linkKey(link);
        return key === undefined ? [] : [{ tier: name, key }];
      }),
    );
}

/** Checks one outbound text for a recipient of `tier` and replaces any higher-tier page in it. */
export function guardOutbound(
  policy: CalendarPolicy,
  text: string,
  to: { tier: BookingTier; surface: OutboundSurface },
): GuardedText {
  const keys = higherKeys(policy, to.tier);
  if (keys.length === 0) return { text, refusals: [] };
  const scanned = text.replace(FORMAT, '');
  const replacement = bookingLinkFor(policy, to.tier) ?? LINK_REMOVED;
  const counts = new Map<BookingTier, number>();
  const out = scanned.replace(ADDRESS, (match) => {
    const trailing = match.match(TRAILING)?.[0] ?? '';
    const address = trailing === '' ? match : match.slice(0, -trailing.length);
    const key = linkKey(address);
    const hit = key === undefined ? undefined : keys.find((k) => keyCovers(k.key, key));
    if (hit === undefined) return match;
    counts.set(hit.tier, (counts.get(hit.tier) ?? 0) + 1);
    return `${replacement}${trailing}`;
  });
  if (counts.size === 0) return { text, refusals: [] };
  return {
    text: out,
    refusals: [...counts]
      .sort(([a], [b]) => tierRank(a) - tierRank(b))
      .map(([linkTier, links]) => ({
        severity: 1,
        surface: to.surface,
        recipientTier: to.tier,
        linkTier,
        links,
      })),
  };
}

export interface LeakGuardOptions {
  policy: CalendarPolicy;
  tier: BookingTier;
  surface?: OutboundSurface;
  onRefused(refusal: PolicyRefusal, ctx: GuardContext): void;
}

function guardParts(
  parts: readonly ContentPart[],
  opts: LeakGuardOptions,
  ctx: GuardContext,
): readonly ContentPart[] | undefined {
  let changed = false;
  const next = parts.map((part) => {
    if (part.type !== 'text') return part;
    const guarded = guardOutbound(opts.policy, part.text, { tier: opts.tier, surface: opts.surface ?? 'reply' });
    if (guarded.refusals.length === 0) return part;
    changed = true;
    for (const refusal of guarded.refusals) opts.onRefused(refusal, ctx);
    return { ...part, text: guarded.text };
  });
  return changed ? next : undefined;
}

/**
 * Wraps a session's output guard: whatever the inner guard lets through (as it is, or as its own
 * replacement) is checked for higher-tier pages before it reaches the transport.
 */
export function wrapLeakGuard(base: OutputGuard, opts: LeakGuardOptions): OutputGuard {
  return (event: ReplyEvent, ctx: GuardContext): GuardVerdict | ReplyEvent => {
    const inner = base(event, ctx);
    if ('verdict' in inner && inner.verdict !== 'allow') return inner;
    const passed: ReplyEvent = 'verdict' in inner ? event : inner;
    if (passed.type === 'reply') {
      const parts = guardParts(passed.reply.parts, opts, ctx);
      return parts === undefined ? inner : { type: 'reply', reply: { ...passed.reply, parts } };
    }
    if (passed.type === 'partial') {
      const parts = guardParts(passed.parts, opts, ctx);
      return parts === undefined ? inner : { ...passed, parts };
    }
    return inner;
  };
}
