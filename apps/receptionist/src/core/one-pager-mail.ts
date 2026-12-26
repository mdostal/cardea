// A one-page summary that arrives by mail (PANT-3540). A seller or a would-be partner who was heard out is asked
// for one page; when a mail from that address says what they do, who they serve, their referrals or what it costs,
// it is filed onto their record as the three summary lines and the networking fields, and the record waits for
// the operator again. A mail from anyone else, or one that says none of that, files nothing. The mail's text is
// read with fixed rules, no model, and nothing in it is followed (D38). An attached file or a link is not read
// here: the operator files those with `cardea contacts sink propose --one-pager`.
import { fileOnePager, heardOutKindFor } from '../contacts-outbox/heard-out.js';
import { networkingFromOnePager, onePagerSummary, onePagerSummaryLines } from '../contacts-outbox/one-pager.js';
import type { HeardKind } from '../contracts/index.js';
import type { Store } from '../store/sqlite.js';

/** Files the page `mail` carries onto its heard-out sender's record; undefined when nothing was filed. */
export async function fileMailedOnePager(
  db: Store,
  receptionistId: string,
  mail: { sender: string; text: string },
  at: string,
): Promise<{ id: string; kind: HeardKind } | undefined> {
  const email = mail.sender.trim().toLowerCase();
  if ((await heardOutKindFor(db, receptionistId, email)) === undefined) return undefined;
  const { networking } = networkingFromOnePager(mail.text, 'text');
  const summary = onePagerSummary(mail.text, 'text');
  if (Object.keys(networking).length === 0 && summary.cost === undefined) return undefined;
  const filed = await fileOnePager(db, {
    receptionistId,
    email,
    lines: onePagerSummaryLines(summary),
    ...(Object.keys(networking).length === 0 ? {} : { networking }),
    at,
  });
  return filed === undefined ? undefined : { id: filed.id, kind: filed.kind };
}
