// The pieces of "How it is built", by group: what each is set to, and whether that is the recommended
// one. Every value is shown as text, never as markup.
import type { WizardStackRow } from '../api/operations';

export function StackList({ rows }: { rows: readonly WizardStackRow[] }) {
  return (
    <ul className="stack-list" aria-label="How it is built">
      {rows.map((row) => (
        <li key={row.capability} className="stack-row">
          <span className="stack-piece">
            {row.group} · {row.label}
          </span>{' '}
          <span className="stack-adapter">{row.adapter ?? 'none'}</span> <StackMark row={row} />
          {row.note ? <p className="stack-note">{row.note}</p> : null}
        </li>
      ))}
    </ul>
  );
}

function StackMark({ row }: { row: WizardStackRow }) {
  if (row.state === 'recommended') return <span className="badge ok">Recommended</span>;
  if (row.state === 'skipped')
    return <span className="badge warn">{row.from ? `${row.from} skipped` : 'Skipped'}</span>;
  const chosen = row.from ? `Chosen in ${row.from}` : 'Chosen';
  return (
    <span className="badge info">
      {chosen}; recommended: {row.recommended ?? 'none'}
    </span>
  );
}
