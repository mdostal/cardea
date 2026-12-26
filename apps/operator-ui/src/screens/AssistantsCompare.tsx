// The assistant comparison screen (PANT-3388), on `assistants.compare`: per role this session may reach and
// per assistant, the calls it answered, how many the mix picked it for, the average score and how many are
// scored, the outcomes, the average length and hang-ups, and the verdict line ("too few calls to tell", ...).
// "Only calls from the mix" measures every assistant on callers drawn the same way.
import { useCallback, useEffect, useState } from 'react';
import type { AssistantComparison, RoleComparison } from '../api/operations';
import { useDeskName } from '../app/Directory';
import { useServices } from '../app/services';
import { Button } from '../components/Button';
import { EmptyState } from '../components/EmptyState';
import { StatusLine } from '../components/StatusLine';

export function formatSeconds(seconds: number | null): string {
  if (seconds === null) return 'none';
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return minutes === 0 ? `${rest} s` : `${minutes} min ${rest} s`;
}

function Row({ row }: { row: AssistantComparison }) {
  return (
    <tr>
      <th scope="row">{row.assistant}</th>
      <td>{row.calls}</td>
      <td>{row.from_mix}</td>
      <td>{row.score === null ? 'not scored' : `${row.score} (${row.scored_calls} scored)`}</td>
      <td>{row.outcomes.forwarded}</td>
      <td>{row.outcomes.message_taken}</td>
      <td>{row.outcomes.ended}</td>
      <td>{formatSeconds(row.average_seconds)}</td>
      <td>{row.hang_ups}</td>
      <td>{row.enough_calls ? 'yes' : 'too few'}</td>
    </tr>
  );
}

function RoleTable({ role, minCalls }: { role: RoleComparison; minCalls: number }) {
  const deskName = useDeskName();
  return (
    <section className="card stack" aria-label={`Assistants of ${deskName(role.role)}`}>
      <h2>{deskName(role.role)}</h2>
      <p>{role.verdict}</p>
      {role.assistants.length === 0 ? (
        <p className="muted small">No calls yet.</p>
      ) : (
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th scope="col">Assistant</th>
                <th scope="col">Calls</th>
                <th scope="col">From the mix</th>
                <th scope="col">Score (0 to 100)</th>
                <th scope="col">Forwarded</th>
                <th scope="col">Message taken</th>
                <th scope="col">Ended</th>
                <th scope="col">Average length</th>
                <th scope="col">Hang-ups</th>
                <th scope="col">Enough calls ({minCalls})</th>
              </tr>
            </thead>
            <tbody>
              {role.assistants.map((row) => (
                <Row key={row.assistant} row={row} />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

export function AssistantsCompare() {
  const { client } = useServices();
  const [fromMixOnly, setFromMixOnly] = useState(false);
  const [data, setData] = useState<{ min_calls: number; roles: RoleComparison[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await client.call('assistants.compare', { from_mix_only: fromMixOnly });
      if (res.kind !== 'done') {
        setError('Could not load the comparison.');
        return;
      }
      setData(res.data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load the comparison.');
    } finally {
      setBusy(false);
    }
  }, [client, fromMixOnly]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <section className="stack">
      <div className="row spread">
        <h1>Compare assistants</h1>
        <Button variant="secondary" disabled={busy} onClick={() => void load()}>
          Refresh
        </Button>
      </div>
      <p className="muted small">How each assistant of a role does on its calls.</p>
      <label className="row">
        <input type="checkbox" checked={fromMixOnly} onChange={(event) => setFromMixOnly(event.target.checked)} />
        <span>Only calls from the mix</span>
      </label>

      {error ? <StatusLine tone="warn">{error}</StatusLine> : null}

      {data && data.roles.length === 0 ? (
        <EmptyState title="No roles to compare">Roles this session may reach appear here.</EmptyState>
      ) : null}
      {data?.roles.map((role) => (
        <RoleTable key={role.role} role={role} minCalls={data.min_calls} />
      ))}
    </section>
  );
}
