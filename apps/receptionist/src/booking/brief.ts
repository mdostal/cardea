// D109. No model, browsing tools or calendar writes. The caller can name a host,
// never a path, port, query, credential or redirect target.
import { pageLines, plainLine } from '../knowledge/page-lines.js';
import { isPublicHttps, publicGet } from '../net/public-get.js';
import type { Store } from '../store/sqlite.js';
import { isFreeMail, registrableDomain } from '../triage/signals.js';
import { openBookingStore, type StoredBooking } from './store.js';

export interface CompanyLookup {
  description(host: string): Promise<string | undefined>;
}

/**
 * Reads one HTTPS homepage through `get` (the public fetch; a test hands a fake). Nothing but the host goes out, and
 * a redirect, an error or something that is not a page is no description: one request, never a second.
 */
export function homepageReader(get: typeof publicGet = publicGet): CompanyLookup {
  return {
    async description(host) {
      const url = new URL(`https://${host}/`);
      if (!isPublicHttps(url) || url.hostname !== host) return;
      const page = await get(url, { Accept: 'text/html, text/plain' }, 512_000);
      const type = page.contentType?.split(';')[0]?.toLowerCase().trim();
      if (page.status !== 200 || (type !== 'text/html' && type !== 'text/plain')) return;
      const lines = pageLines(page.body.toString('utf8'), type === 'text/html' ? 'html' : 'text');
      return (lines.find((l) => l.kind === 'summary') ?? lines.find((l) => l.kind === 'text' && l.text.length >= 20))
        ?.text;
    },
  };
}

export const publicCompany: CompanyLookup = homepageReader();

/**
 * The host a company lookup may read: a public domain name, lower case, never an IP address, a free mail domain or a
 * local name. Undefined for anything else (the call screen's lookup refuses it). The fetch itself refuses a name that
 * resolves to a private address.
 */
export function companyHost(raw: string | undefined) {
  const host = raw?.toLowerCase();
  if (!host || host.length > 253 || !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(host)) return;
  if (isFreeMail(registrableDomain(host)) || !isPublicHttps(new URL(`https://${host}/`))) return;
  return host;
}

/** One public claim and the page it was read from. */
export interface PublicClaim {
  claim: string;
  source: string;
}

/**
 * Public research is stored apart from the operator's private notes, so a hosting assistant (PANT-3342)
 * can be handed `public` alone. Private notes come from the booking itself and stay with the operator.
 */
export interface Brief {
  public: PublicClaim[];
  private: string[];
}

export async function research(b: StoredBooking, lookup: CompanyLookup): Promise<Brief> {
  const email = b.attendeeEmail?.match(/^[^@\s]+@([^@\s]+)$/)?.[1];
  const fromEmail = companyHost(email);
  const host =
    fromEmail ??
    b.note
      ?.split(/\s+/)
      .map((word) =>
        companyHost(
          word
            .replace(/^https?:\/\//i, '')
            .split('/')[0]
            ?.replace(/[.,;]$/, ''),
        ),
      )
      .find(Boolean);
  const quote = host ? await lookup.description(host) : undefined;
  return {
    public: quote
      ? [{ claim: `Company description: “${plainLine(quote).slice(0, 500)}”`, source: `https://${host}/` }]
      : [],
    private: [
      `Booking: ${b.slotStart} · ${plainLine(b.attendeeName)}`,
      `Purpose (booking): ${plainLine(b.note || b.title || '') || 'Not stated.'}`,
      host ? `Company domain (booking ${fromEmail ? 'email' : 'note'}): ${host}` : 'No company domain found.',
      'Questions: What outcome would help? Who should be involved in the next step?',
    ],
  };
}

/** The operator's plain-text view: private notes, then each public claim with its source page. */
export function briefText(brief: Brief) {
  const claims = brief.public.map((c) => `${c.claim} (source: ${c.source})`);
  return [...brief.private, ...(claims.length ? claims : ['No public description found.'])].join('\n');
}

/** SQL for the stored brief as one value, so a notice is claimed only when either part changed. */
export const BRIEF_VERSION = '(brief_public || char(10) || brief_private)';

interface BriefRow {
  brief_public: string | null;
  brief_private: string | null;
}

const CURRENT = "FROM booking_requests WHERE id=? AND state='booked' AND slot_start=brief_slot";

function parseBrief(row: BriefRow | undefined): Brief | null {
  if (!row?.brief_public || !row.brief_private) return null;
  return { public: JSON.parse(row.brief_public), private: JSON.parse(row.brief_private) };
}

/** The stored brief for a current booking, public research and private notes kept apart. */
export async function readBrief(db: Store, id: string) {
  return parseBrief(await db.get<BriefRow>(`SELECT brief_public,brief_private ${CURRENT}`, [id]));
}

/** Only the public research with its sources, never the private notes (for PANT-3342). */
export async function readPublicResearch(db: Store, id: string) {
  return (await readBrief(db, id))?.public ?? null;
}

export async function showBrief(db: Store, id: string) {
  const brief = await readBrief(db, id);
  return brief ? briefText(brief) : null;
}

export async function refreshBrief(db: Store, id: string, lookup = publicCompany) {
  const b = await (await openBookingStore(db)).get(id);
  if (!b || b.state !== 'booked' || Date.parse(b.slotStart) <= Date.now()) return null;
  let brief: Brief;
  try {
    brief = await research(b, lookup);
  } catch {
    // A temporary network failure must not replace a good description.
    const fresh = await research(b, { description: async () => undefined });
    brief = { public: (await readBrief(db, id))?.public ?? [], private: fresh.private };
  }
  const result = await db.run(
    `UPDATE booking_requests SET brief_public=?,brief_private=?,brief_slot=slot_start,brief_checked=?
    WHERE id=? AND state='booked' AND slot_start=? AND updated_at=? AND julianday(slot_start)>julianday('now')`,
    [JSON.stringify(brief.public), JSON.stringify(brief.private), Date.now(), id, b.slotStart, b.updatedAt],
  );
  return result.changes ? briefText(brief) : null;
}
