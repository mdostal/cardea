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

export const publicCompany: CompanyLookup = {
  async description(host) {
    const url = new URL(`https://${host}/`);
    if (!isPublicHttps(url) || url.hostname !== host) return;
    const page = await publicGet(url, { Accept: 'text/html, text/plain' }, 512_000);
    const type = page.contentType?.split(';')[0]?.toLowerCase().trim();
    if (page.status !== 200 || (type !== 'text/html' && type !== 'text/plain')) return;
    const lines = pageLines(page.body.toString('utf8'), type === 'text/html' ? 'html' : 'text');
    return (lines.find((l) => l.kind === 'summary') ?? lines.find((l) => l.kind === 'text' && l.text.length >= 20))
      ?.text;
  },
};

function companyHost(raw: string | undefined) {
  const host = raw?.toLowerCase();
  if (!host || host.length > 253 || !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(host)) return;
  if (isFreeMail(registrableDomain(host)) || !isPublicHttps(new URL(`https://${host}/`))) return;
  return host;
}

export async function research(b: StoredBooking, lookup: CompanyLookup) {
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
  return [
    `Booking: ${b.slotStart} · ${plainLine(b.attendeeName)}`,
    `Purpose (booking): ${plainLine(b.note || b.title || '') || 'Not stated.'}`,
    host ? `Company domain (booking ${fromEmail ? 'email' : 'note'}): ${host}` : 'No company domain found.',
    quote
      ? `Company description (https://${host}/): “${plainLine(quote).slice(0, 500)}”`
      : 'No public description found.',
    'Questions: What outcome would help? Who should be involved in the next step?',
  ].join('\n');
}

export async function showBrief(db: Store, id: string) {
  return (
    (
      await db.get<{ brief_text: string | null }>(
        "SELECT brief_text FROM booking_requests WHERE id=? AND state='booked' AND slot_start=brief_slot",
        [id],
      )
    )?.brief_text ?? null
  );
}

export async function refreshBrief(db: Store, id: string, lookup = publicCompany) {
  const b = await (await openBookingStore(db)).get(id);
  if (!b || b.state !== 'booked' || Date.parse(b.slotStart) <= Date.now()) return null;
  let text: string;
  try {
    text = await research(b, lookup);
  } catch {
    // A temporary network failure must not replace a good description.
    const prior = await showBrief(db, id);
    text = prior ?? (await research(b, { description: async () => undefined }));
  }
  const result = await db.run(
    `UPDATE booking_requests SET brief_text=?,brief_slot=slot_start,brief_checked=?
    WHERE id=? AND state='booked' AND slot_start=? AND updated_at=? AND julianday(slot_start)>julianday('now')`,
    [text, Date.now(), id, b.slotStart, b.updatedAt],
  );
  return result.changes ? text : null;
}
