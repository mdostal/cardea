import { useState } from 'react';
import type { OperationOutput } from '../api/operations';
import { useServices } from '../app/services';
import { AtATerminal } from '../components/AtATerminal';
import { StatusLine } from '../components/StatusLine';
import { ROUTE_TEXT } from './text';

type RecordRow = OperationOutput<'trust.list'>['records'][number];

export function DeskReport({ slug }: { slug: string }) {
  const { client } = useServices();
  const [report, setReport] = useState<OperationOutput<'inbound.report'>>();
  const [records, setRecords] = useState<RecordRow[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function load() {
    setBusy(true);
    setError('');
    try {
      const [trust, daily] = await Promise.all([
        client.call('trust.list', { slug }),
        client.call('inbound.report', { slug }),
      ]);
      if (trust.kind === 'done') setRecords(trust.data.records);
      if (daily.kind === 'done') setReport(daily.data);
    } catch {
      setError('Could not load the daily report and automatic replies.');
    } finally {
      setBusy(false);
    }
  }
  async function stop(row: RecordRow) {
    setBusy(true);
    setError('');
    try {
      const result = await client.call('trust.demote', { slug, route: row.route, kind: row.kind });
      if (result.kind === 'done' && !result.data.promoted)
        setRecords((current) => current.map((item) => (item === row ? { ...item, promoted: false } : item)));
      else setError('Could not turn off automatic replies.');
    } catch {
      setError('Could not turn off automatic replies.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <section aria-label="Daily report and automatic replies">
      <button type="button" disabled={busy} onClick={() => void load()}>
        {report ? 'Refresh daily report' : 'Show daily report and automatic replies'}
      </button>
      {error ? <StatusLine tone="bad">{error}</StatusLine> : null}
      {report ? (
        <>
          <h2>Daily report · {report.day} UTC</h2>
          <p>
            Sent automatically {report.automatic}. Now waiting {report.waiting}, quarantined {report.quarantined}.
          </p>
          <ul>
            {report.routes.map(({ route, count }) => (
              <li key={route}>
                {ROUTE_TEXT[route]} ({count})
              </li>
            ))}
          </ul>
          <h2>Automatic replies</h2>
          {records.length === 0 ? <p>No decisions yet.</p> : null}
          {records.map((row) => (
            <div key={row.route + row.kind}>
              <h3>
                {ROUTE_TEXT[row.route]} · {row.kind}
              </h3>
              <p>
                Approved unchanged {row.approved}, edited {row.edited}, dropped {row.dropped}.
              </p>
              {row.promoted ? (
                <button type="button" disabled={busy} onClick={() => void stop(row)}>
                  Turn off automatic {row.kind} replies for {ROUTE_TEXT[row.route]}
                </button>
              ) : row.suggest ? (
                <>
                  <p>Eligible for promotion. Promotion is decided at a terminal on purpose, so no page does it.</p>
                  <AtATerminal command={`cardea trust promote ${slug} ${row.route} ${row.kind}`} />
                </>
              ) : (
                <p>Automatic replies off.</p>
              )}
            </div>
          ))}
        </>
      ) : null}
    </section>
  );
}
