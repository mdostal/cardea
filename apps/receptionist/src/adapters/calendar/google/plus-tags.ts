// Plus-tag invitation routing for a shared concierge Google account (s10-calendar-plus-tags, S10.12).
//
// Invitations sent to `<account>+<receptionist>@<domain>` are matched case-insensitively to that
// receptionist's slug or configured aliases. Invitations without a matching tag are never routed
// to another receptionist, and unmatched counts are reported without PII.
import { normaliseCalendarAddress } from '../../../calendar/select.js';
import type { CalendarEvent } from '../../../contracts/calendar.js';

/** Target lead time before meeting start for concierge-routed joins (~60 s). */
export const CONCIERGE_JOIN_BEFORE_SECONDS = 60;

export interface ConciergeReceptionistTarget {
  /** Receptionist slug (primary plus-tag). */
  slug: string;
  /** Optional extra plus-tag aliases that also route to this receptionist. */
  aliases?: readonly string[];
}

function splitAccount(raw: string): { local: string; domain: string } | undefined {
  const norm = normaliseCalendarAddress(raw);
  const at = norm.indexOf('@');
  if (at <= 0 || at !== norm.lastIndexOf('@') || at === norm.length - 1) return undefined;
  const fullLocal = norm.slice(0, at);
  const domain = norm.slice(at + 1);
  const plus = fullLocal.indexOf('+');
  const local = plus === -1 ? fullLocal : fullLocal.slice(0, plus);
  if (local === '' || domain === '') return undefined;
  return { local, domain };
}

/** Builds `<account>+<tag>@<domain>` in normalised lowercase form. */
export function plusTagAddress(conciergeAccount: string, tag: string): string {
  const base = splitAccount(conciergeAccount);
  const cleanTag = tag.trim().toLowerCase();
  if (base === undefined || cleanTag === '' || /[\s@+]/.test(cleanTag)) {
    throw new Error('conciergeAccount and tag must form a valid plus-tagged email address');
  }
  return `${base.local}+${cleanTag}@${base.domain}`;
}

/**
 * Extracts `<tag>` from `<account>+<tag>@<domain>` when `address` matches `conciergeAccount`
 * (case-insensitive). Returns `undefined` for bare `<account>@<domain>`, other domains, or empty tags.
 */
export function parsePlusTag(address: string, conciergeAccount: string): string | undefined {
  const base = splitAccount(conciergeAccount);
  if (base === undefined) return undefined;
  const norm = normaliseCalendarAddress(address);
  const at = norm.indexOf('@');
  if (at <= 0 || at !== norm.lastIndexOf('@')) return undefined;
  const domain = norm.slice(at + 1);
  if (domain !== base.domain) return undefined;
  const local = norm.slice(0, at);
  const prefix = `${base.local}+`;
  if (!local.startsWith(prefix)) return undefined;
  const tag = local.slice(prefix.length).trim();
  return tag === '' ? undefined : tag;
}

/** True when any attendee on `event` carries a plus-tag for `conciergeAccount` matching one of `tags`. */
export function matchesPlusTag(
  event: CalendarEvent,
  conciergeAccount: string,
  tags: readonly string[],
): boolean {
  const wanted = new Set(tags.map((t) => t.trim().toLowerCase()).filter((t) => t !== ''));
  if (wanted.size === 0) return false;
  return event.attendees.some((attendee) => {
    const tag = parsePlusTag(attendee.address, conciergeAccount);
    return tag !== undefined && wanted.has(tag);
  });
}

/**
 * Routes events from a shared concierge calendar to each matching receptionist by attendee plus-tag.
 * Events without a matching tag are not routed to any receptionist. `onUnmatched` receives only a
 * count (never attendee addresses or event text).
 */
export function routeConciergeEvents(
  events: readonly CalendarEvent[],
  conciergeAccount: string,
  receptionists: readonly ConciergeReceptionistTarget[],
  opts?: { onUnmatched?: (count: number) => void },
): Map<string, CalendarEvent[]> {
  const routed = new Map<string, CalendarEvent[]>();
  const tagToSlugs = new Map<string, string[]>();

  for (const r of receptionists) {
    routed.set(r.slug, []);
    const allTags = [r.slug, ...(r.aliases ?? [])];
    for (const raw of allTags) {
      const tag = raw.trim().toLowerCase();
      if (tag === '') continue;
      const list = tagToSlugs.get(tag) ?? [];
      if (!list.includes(r.slug)) list.push(r.slug);
      tagToSlugs.set(tag, list);
    }
  }

  let unmatched = 0;
  for (const event of events) {
    const matchedSlugs = new Set<string>();
    for (const attendee of event.attendees) {
      const tag = parsePlusTag(attendee.address, conciergeAccount);
      if (tag === undefined) continue;
      const slugs = tagToSlugs.get(tag);
      if (slugs === undefined) continue;
      for (const slug of slugs) matchedSlugs.add(slug);
    }
    if (matchedSlugs.size === 0) {
      unmatched += 1;
      continue;
    }
    for (const slug of matchedSlugs) {
      routed.get(slug)?.push(event);
    }
  }

  if (unmatched > 0) opts?.onUnmatched?.(unmatched);
  return routed;
}
