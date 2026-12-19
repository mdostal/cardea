import type { Store } from '../store/sqlite.js';
import { TRIAGE_ROUTES } from './types.js';

export function yesterday(now = new Date()) {
  return new Date(now.getTime() - 86400000).toISOString().slice(0, 10);
}

export async function dailyReport(store: Store, day: string) {
  const rows = await store.all<{ route: string; total: number }>('SELECT route,total FROM daily_routes WHERE day=?', [
    day,
  ]);
  const counts = await store.get<{ automatic: number; waiting: number; quarantined: number }>(
    `SELECT
    (SELECT count(*) FROM held_replies WHERE automatic=1 AND substr(sent_at,1,10)=?) automatic,
    (SELECT count(*) FROM held_replies WHERE state='held' AND route IS NOT NULL) waiting,
    (SELECT count(*) FROM quarantine WHERE state='quarantined') quarantined`,
    [day],
  );
  if (!counts) throw new Error('Missing report counts');
  return {
    day,
    routes: TRIAGE_ROUTES.map((route) => ({ route, count: rows.find((r) => r.route === route)?.total ?? 0 })),
    ...counts,
    links: ['/ui/inbox', '/ui/replies'],
  };
}

export async function claimReport(store: Store, day: string) {
  return store.transaction(async (tx) => {
    const claim = await tx.run('INSERT OR IGNORE INTO daily_notices(day) VALUES(?)', [day]);
    if (!claim.changes) return;
    return dailyReport(tx, day);
  });
}

export function reportText(report: Awaited<ReturnType<typeof dailyReport>>, base = '') {
  return [
    `Inbound desk · ${report.day} UTC`,
    ...report.routes.map((r) => `${r.route} ${r.count}`),
    `Sent automatically ${report.automatic}. Now waiting ${report.waiting}, quarantined ${report.quarantined}.`,
    ...report.links.map((link) => base.replace(/\/$/, '') + link),
  ].join('\n');
}
