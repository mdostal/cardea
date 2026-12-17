// The pieces of "How it is built", by group: what each is set to, and whether that is the recommended
// one, each adapter by its plain label (PANT-2740); the ids are behind "Technical names". Every value
// is shown as text, never as markup.
import type { WizardStackRow } from '../api/operations';

export function StackList({ rows }: { rows: readonly WizardStackRow[] }) {
  const technical = rows.filter((row) => row.adapter !== null);
  return (
    <>
      <ul className="stack-list" aria-label="How it is built">
        {rows.map((row) => (
          <li key={row.capability} className="stack-row">
            <span className="stack-piece">
              {row.group} · {row.label}
            </span>{' '}
            <span className="stack-adapter">{row.adapterLabel}</span> <StackMark row={row} />
            {row.note ? <p className="stack-note">{row.note}</p> : null}
          </li>
        ))}
      </ul>
      {technical.length > 0 ? (
        <details className="technical-names small muted">
          <summary>Technical names</summary>
          <ul>
            {technical.map((row) => (
              <li key={row.capability}>
                {row.label}: <code>{row.adapter}</code>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </>
  );
}

function StackMark({ row }: { row: WizardStackRow }) {
  if (row.state === 'recommended') return <span className="badge ok">Recommended</span>;
  if (row.state === 'skipped')
    return <span className="badge warn">{row.from ? `${row.from} skipped` : 'Skipped'}</span>;
  const chosen = row.from ? `Chosen in ${row.from}` : 'Chosen';
  return (
    <span className="badge info">
      {chosen}; recommended: {row.recommendedLabel}
    </span>
  );
}
