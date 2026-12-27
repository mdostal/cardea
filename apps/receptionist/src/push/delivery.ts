// How things reach the operator (PANT-3530, `house_rules.delivery`): a taken message or a booking is pushed at once
// (`now`), left for the daily list (`daily`), or pushed at once only when it scores at least
// `house_rules.delivery_score` (`above_score`). Only the `message` and `booking` pushes are held back: a handover is
// a caller waiting on the line, and an approval waits for the operator, so those always go.
// The score is the value rating (s21-value-rating) of the caller's latest rated booking, read in code; a caller with
// no rating has no score, and their items wait for the daily list. A message whose note starts with `URGENT:` (the
// urgent rule outside its hours, screening/through.ts) is pushed whatever the mode, as an ordinary push.
import type { PushKind } from '../contracts/push.js';
import type { HomePath } from '../home/resolve.js';
import { type DeliveryMode, houseRulesOf } from '../settings/house-rules.js';
import { readSettings } from '../settings/service.js';
import { readReceptionistFile } from '../store/receptionist-store.js';
import { parseSlug } from '../store/slug.js';
import type { Store } from '../store/sqlite.js';

/** The pushes the delivery rule holds back. */
export const HELD_KINDS: readonly PushKind[] = Object.freeze(['message', 'booking']);

/** Whether an item goes out at once under `mode`; `score` is undefined when nothing rated the caller. */
export function deliversNow(
  mode: DeliveryMode,
  threshold: number,
  item: { score?: number | undefined; urgent: boolean },
): boolean {
  if (item.urgent || mode === 'now') return true;
  if (mode === 'daily') return false;
  return item.score !== undefined && item.score >= threshold;
}

/** The contact a pushed item is about, and whether a taken message was marked urgent. */
async function itemOf(db: Store, kind: PushKind, id: string): Promise<{ contactId?: string; urgent: boolean }> {
  if (kind === 'message') {
    const row = await db.get<{ contact_id: string; note: string | null }>(
      'select contact_id, note from messages where id = ?',
      [id],
    );
    return { ...(row === undefined ? {} : { contactId: row.contact_id }), urgent: /^\s*URGENT:/.test(row?.note ?? '') };
  }
  // A booking push carries its call's id.
  const row = await db.get<{ contact_id: string }>('select contact_id from calls where id = ?', [id]);
  return { ...(row === undefined ? {} : { contactId: row.contact_id }), urgent: false };
}

/** The value score of a contact's latest rated booking, or undefined. */
export async function contactScore(db: Store, contactId: string): Promise<number | undefined> {
  const row = await db.get<{ score: number }>(
    `select v.score from value_ratings v join booking_requests b on v.item_kind = 'booking' and v.item_id = b.id
      where b.contact_id = ? order by v.rated_at desc, v.version desc limit 1`,
    [contactId],
  );
  return row?.score;
}

/** Whether the `kind` push for `id` goes out at once for receptionist `slug`, as stored now. */
export async function storedDeliversNow(
  home: HomePath,
  slug: string | null,
  kind: PushKind,
  id: string,
): Promise<boolean> {
  if (slug === null || !HELD_KINDS.includes(kind)) return true;
  const parsed = parseSlug(slug);
  if (!parsed.ok) return true;
  return readReceptionistFile(home, parsed.slug, async (db) => {
    const rules = houseRulesOf((await readSettings(db)).document as Parameters<typeof houseRulesOf>[0]);
    if (rules.delivery === 'now') return true;
    const item = await itemOf(db, kind, id);
    const score =
      rules.delivery === 'above_score' && item.contactId !== undefined
        ? await contactScore(db, item.contactId)
        : undefined;
    return deliversNow(rules.delivery, rules.delivery_score, { score, urgent: item.urgent });
  });
}
