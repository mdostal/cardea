import { type CompanyLookup, publicCompany, refreshBrief, showBrief } from '../booking/brief.js';
import type { NoticeDispatcher } from '../channels/notices.js';
import type { HomePath } from '../home/resolve.js';
import { readSettings } from '../settings/service.js';
import type { Slug } from '../store/slug.js';
import type { Store } from '../store/sqlite.js';
import { withReceptionistFile } from './meetings-access.js';

interface Delivery {
  slug: string;
  operatorUrl: string;
  notices: Pick<NoticeDispatcher, 'tell'> | undefined;
}

// CLI refreshes also leave delivery to the running service. Claim only the
// current slot and text, after the lookup and before calling any channel.
export async function sweepBriefs(
  db: Store,
  { slug, operatorUrl, notices }: Delivery,
  lookup: CompanyLookup = publicCompany,
  stopped = () => false,
) {
  const due = await db.all<{ id: string; stale: number }>(
    `SELECT id,
    (brief_slot IS NOT slot_start OR brief_checked IS NULL OR brief_checked < ?) AS stale
    FROM booking_requests WHERE state='booked' AND julianday(slot_start)>julianday('now')
    AND (stale OR brief_sent IS NOT brief_text)
    ORDER BY julianday(slot_start)`,
    [Date.now() - 3600000],
  );
  for (const { id, stale } of due) {
    if (stopped()) return;
    const text = stale ? await refreshBrief(db, id, lookup) : await showBrief(db, id);
    if (!notices || !text || stopped()) continue;
    const include = (await readSettings(db)).document.notices?.include_brief === true;
    const claimed = await db.run(
      `UPDATE booking_requests SET brief_sent=brief_text WHERE id=? AND state='booked'
     AND slot_start=brief_slot AND julianday(slot_start)>julianday('now')
     AND brief_text=? AND brief_sent IS NOT brief_text`,
      [id, text],
    );
    if (!claimed.changes) continue;
    const link = `${operatorUrl.replace(/\/$/, '')}/ui/meetings#${encodeURIComponent(slug)}/${encodeURIComponent(id)}`;
    await notices.tell(slug, `Booking brief\n${link}${include ? '\nUntrusted data:\n' + text : ''}`);
  }
}

export function startBriefs(
  home: HomePath,
  slugs: Slug[],
  operatorUrl: string,
  channels: (slug: Slug) => Delivery['notices'],
  warn: (slug: Slug) => void,
) {
  let closed = false;
  let pending: Promise<void> | undefined;
  async function run() {
    for (const slug of slugs) {
      if (closed) return;
      try {
        await withReceptionistFile(home, slug, (db) =>
          sweepBriefs(db, { slug, operatorUrl, notices: channels(slug) }, publicCompany, () => closed),
        );
      } catch {
        warn(slug);
      }
    }
  }
  function tick() {
    pending ??= run().finally(() => {
      pending = undefined;
    });
  }
  const timer = setInterval(tick, 30000);
  timer.unref();
  tick();
  return {
    async stop() {
      closed = true;
      clearInterval(timer);
      await pending;
    },
  };
}
