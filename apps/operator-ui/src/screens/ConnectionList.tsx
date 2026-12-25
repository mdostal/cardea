// What the receptionist is connected to, in the server's own plain words (PANT-3424): the connections most
// operators set up first, the rest one step further. Connecting or changing one opens its setup page.
import { Link } from 'wouter';
import type { SettingsView } from '../api/operations';
import { reconfigurePath } from './Settings';

type Row = SettingsView['adapters'][number];

function Rows({ rows }: { rows: readonly Row[] }) {
  return (
    <ul className="connections">
      {rows.map((row) => (
        <li key={row.capability} data-connected={row.adapter === null ? 'no' : 'yes'}>
          <span className="connection-text">
            <strong>{row.label}</strong>
            <span className="small muted">{row.adapter === null ? row.about : (row.adapter_label ?? row.adapter)}</span>
          </span>
          <Link href={reconfigurePath(row.capability)} className="btn btn-secondary">
            {row.adapter === null ? 'Connect' : 'Change'}
            <span className="sr-only">: {row.label}</span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

export function ConnectionList({ adapters }: { adapters: readonly Row[] }) {
  // The key store is fixed and has nothing to choose.
  const named = adapters.filter((row) => row.label !== undefined && row.settings !== 'fixed');
  if (named.length === 0) return null;
  const main = named.filter((row) => row.main);
  const more = named.filter((row) => !row.main);
  return (
    <section className="card settings-group" aria-label="Connections">
      <h2>Connections</h2>
      <Rows rows={main} />
      {more.length > 0 ? (
        <details>
          <summary>More connections</summary>
          <Rows rows={more} />
        </details>
      ) : null}
    </section>
  );
}
