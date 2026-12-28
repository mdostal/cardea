// The install desk backlog on the Inbox page (S13.19, PANT-3242): one row per desk item from
// `desk.backlog.list`, or the install daily report from `desk.backlog.report`, which folds the same
// events at the end of one UTC day, so both show the same item ids and timelines. Filters: one category
// and, separately, waiting on you. Rows page with `next`. Expanding a row shows who did what, why and when.
//
// Both operations are install-wide: a session that reaches every receptionist runs them (D110). A
// device paired for some receptionists is refused, and this section then says so and shows no rows
// and no counts. Every value is shown as text.
import { useState } from 'react';
import { OperationError } from '../api/client';
import type { DeskBacklogFilter, DeskBacklogRow, DeskCategory, OperationOutput } from '../api/operations';
import { useNameOf } from '../app/receptionists';
import { useServices } from '../app/services';
import { StatusLine } from '../components/StatusLine';

export const DESK_CATEGORY_TEXT: Record<DeskCategory, string> = {
  scam: 'Scam',
  lead: 'Lead',
  reverse_call_check: 'Reverse-call check',
  other: 'Other',
};
const ACTOR_TEXT = { router: 'Router', screener: 'Screener', operator: 'You' } as const;
export const DESK_INSTALL_ONLY =
  'Only a device signed in for every receptionist sees the desk backlog. This one is signed in for some of them only.';
const PAGE = 25;

type Mode = 'now' | 'report';
type Totals = OperationOutput<'desk.backlog.report'>['totals'];

function yesterday(): string {
  return new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
}

function Row({ row }: { row: DeskBacklogRow }) {
  const nameOf = useNameOf();
  return (
    <li data-desk-item={row.id}>
      <details>
        <summary>
          <code>{row.id}</code> · {row.category === null ? 'Not routed yet' : DESK_CATEGORY_TEXT[row.category]} ·{' '}
          {row.status}
          {row.hold_reason ? ` (${row.hold_reason})` : ''} ·{' '}
          {row.receptionist ? nameOf(row.receptionist) : 'no receptionist'}
          {row.waiting ? ' · waiting on you' : ''}
          {row.failed ? ' · delivery failed, retrying' : ''}
        </summary>
        <p className="small muted">
          From {row.source}, rule {row.rule ?? 'none yet'} of revision {row.revision}, outcome {row.outcome ?? 'none'}.
          Received {row.received_at}, last change {row.updated_at}.
        </p>
        <ol aria-label={`Timeline of ${row.id}`}>
          {row.timeline.map((step) => (
            <li key={step.seq}>
              {step.at} · {ACTOR_TEXT[step.actor]} · {step.type}
              {step.reason ? ` · ${step.reason}` : ''}
            </li>
          ))}
        </ol>
      </details>
    </li>
  );
}

export function DeskBacklog() {
  const { client } = useServices();
  const [mode, setMode] = useState<Mode>('now');
  const [day, setDay] = useState(yesterday);
  const [category, setCategory] = useState<DeskCategory | ''>('');
  const [waiting, setWaiting] = useState<'' | 'yes' | 'no'>('');
  const [rows, setRows] = useState<DeskBacklogRow[] | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [totals, setTotals] = useState<{ day: string; totals: Totals } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function load(cursor?: string) {
    setBusy(true);
    setError('');
    const filter: DeskBacklogFilter = {
      limit: PAGE,
      ...(category === '' ? {} : { category }),
      ...(waiting === '' ? {} : { waiting: waiting === 'yes' }),
      ...(cursor === undefined ? {} : { cursor }),
    };
    try {
      let page: { items: DeskBacklogRow[]; next: string | null };
      let report: { day: string; totals: Totals } | null = null;
      if (mode === 'now') {
        const res = await client.call('desk.backlog.list', filter);
        if (res.kind !== 'done') return;
        page = res.data;
      } else {
        const res = await client.call('desk.backlog.report', { ...filter, day });
        if (res.kind !== 'done') return;
        page = res.data;
        report = { day: res.data.day, totals: res.data.totals };
      }
      setRows((current) => (cursor === undefined ? page.items : [...(current ?? []), ...page.items]));
      setNext(page.next);
      setTotals(report);
    } catch (e) {
      setRows(null);
      setNext(null);
      setTotals(null);
      setError(
        e instanceof OperationError && e.code === 'forbidden' ? DESK_INSTALL_ONLY : 'Could not load the desk backlog.',
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-label="Desk backlog" className="inbox-section">
      <h2>Desk backlog</h2>
      <p className="small muted">
        Every item the install desk received, with who routed, screened or decided it and why.
      </p>
      <div className="desk-filters">
        <label>
          Show{' '}
          <select value={mode} onChange={(e) => setMode(e.target.value as Mode)}>
            <option value="now">Now</option>
            <option value="report">Daily report</option>
          </select>
        </label>
        {mode === 'report' ? (
          <label>
            Day (UTC) <input type="date" value={day} onChange={(e) => setDay(e.target.value)} />
          </label>
        ) : null}
        <label>
          Category{' '}
          <select value={category} onChange={(e) => setCategory(e.target.value as DeskCategory | '')}>
            <option value="">All</option>
            {(Object.keys(DESK_CATEGORY_TEXT) as DeskCategory[]).map((c) => (
              <option key={c} value={c}>
                {DESK_CATEGORY_TEXT[c]}
              </option>
            ))}
          </select>
        </label>
        <label>
          Waiting{' '}
          <select value={waiting} onChange={(e) => setWaiting(e.target.value as '' | 'yes' | 'no')}>
            <option value="">All</option>
            <option value="yes">Waiting on you</option>
            <option value="no">Not waiting</option>
          </select>
        </label>
        <button type="button" disabled={busy} onClick={() => void load()}>
          {rows === null ? 'Show desk backlog' : 'Refresh desk backlog'}
        </button>
      </div>
      {error ? <StatusLine tone="bad">{error}</StatusLine> : null}
      {totals ? (
        <p data-desk-totals>
          {totals.day} UTC: {totals.totals.items} items (scam {totals.totals.categories.scam}, lead{' '}
          {totals.totals.categories.lead}, reverse-call check {totals.totals.categories.reverse_call_check}, other{' '}
          {totals.totals.categories.other}, not routed {totals.totals.categories.unrouted}). Waiting on you{' '}
          {totals.totals.waiting}.
        </p>
      ) : null}
      {rows !== null && rows.length === 0 ? <p className="small muted">No desk items match.</p> : null}
      {rows !== null && rows.length > 0 ? (
        <ul aria-label="Desk items">
          {rows.map((row) => (
            <Row key={row.id} row={row} />
          ))}
        </ul>
      ) : null}
      {next ? (
        <button type="button" disabled={busy} onClick={() => void load(next)}>
          Show more
        </button>
      ) : null}
    </section>
  );
}
