// The pictures of Insights (PANT-3892). Each has its numbers as a table beside it, so the picture itself is hidden from
// a screen reader and out of the Tab order; under a pointer its parts open the conversations they stand for. Every
// kind has its own pattern besides its colour, and the number stands on the bar.
import { Link } from 'wouter';
import type { InsightCount } from '../api/operations';
import { Face } from '../app/Face';
import { useReceptionists } from '../app/receptionists';
import { twoLines, useScope } from '../app/scope';
import { columnOf, counted, type Row } from './figures';
import { Count, type Opens } from './Tables';

const KINDS: readonly InsightCount[] = ['answered', 'missed', 'meetings', 'typed'];
/** A part narrower than this share of the widest bar has no room for its number; the table has it. */
const ROOM = 0.05;

function Key({ kinds }: { kinds: readonly InsightCount[] }) {
  return (
    <p className="chart-key small" aria-hidden="true">
      {kinds.map((kind) => (
        <span key={kind}>
          <i data-kind={kind} />
          {columnOf(kind).label}
        </span>
      ))}
    </p>
  );
}

/** One bar per receptionist, as long as it had conversations, in parts by what they were. */
export function WhoBars({ rows, opens }: { rows: readonly Row[]; opens: Opens }) {
  const { list, nameOf } = useReceptionists();
  const { several } = useScope();
  const most = Math.max(1, ...rows.map(({ figures }) => figures.conversations));
  const kinds = KINDS.filter((kind) => rows.some(({ figures }) => figures[kind] > 0));
  return (
    <div className="who-did" aria-hidden="true">
      <Key kinds={kinds} />
      {rows.map(({ slug, figures }) => {
        const one = list?.find((receptionist) => receptionist.slug === slug);
        return (
          <div key={slug} className="who-did-row">
            <span className="who-did-name">
              {one && several ? <Face one={one} small /> : null}
              <span>
                {one ? twoLines(one).name : nameOf(slug)}
                {one && twoLines(one).job ? <small className="muted">{twoLines(one).job}</small> : null}
              </span>
            </span>
            <span className="who-did-bar">
              {kinds.map((kind) => {
                const n = figures[kind];
                if (n === 0) return null;
                const column = columnOf(kind);
                return (
                  <Link
                    key={kind}
                    href={opens(slug, column.filters)}
                    tabIndex={-1}
                    title={`${nameOf(slug)}: ${counted(n, column)}`}
                    data-kind={kind}
                    style={{ width: `${(n / most) * 100}%` }}
                  >
                    {n / most >= ROOM ? <b>{n}</b> : null}
                  </Link>
                );
              })}
              <span className="who-did-all">{figures.conversations === 0 ? 'None' : figures.conversations}</span>
            </span>
          </div>
        );
      })}
    </div>
  );
}

export interface Step {
  key: string;
  /** Under the column, where there is room for a few letters. */
  short: string;
  /** In the table and under the pointer. */
  label: string;
  answered: number;
  missed: number;
  filters: Readonly<Record<string, string>>;
}

/** Columns over time or by hour, with the same numbers as a table that opens under them. */
export function Columns({
  title,
  first,
  steps,
  missedOnly = false,
  opens,
}: {
  title: string;
  /** What the first column of the table is. */
  first: string;
  steps: readonly Step[];
  missedOnly?: boolean;
  opens: Opens;
}) {
  const { who } = useScope();
  const kinds: readonly ('missed' | 'answered')[] = missedOnly ? ['missed'] : ['missed', 'answered'];
  const sum = (one: Step) => kinds.reduce((n, kind) => n + one[kind], 0);
  const most = Math.max(1, ...steps.map(sum));
  // As many words under the columns as fit: every one up to twelve, then each so many.
  const every = Math.ceil(steps.length / 12);
  const labels = Math.ceil(steps.length / every);
  const place = { gridTemplateColumns: `repeat(${steps.length}, minmax(0, 1fr))` };
  const none = steps.every((one) => sum(one) === 0);
  const listOf = (one: Step, kind: 'missed' | 'answered') => opens(who, { ...one.filters, ...columnOf(kind).filters });
  return (
    <section className="chart card" aria-label={title}>
      <h2>{title}</h2>
      {none ? (
        <p className="muted">{missedOnly ? 'No missed calls.' : 'No phone calls.'}</p>
      ) : (
        <>
          {missedOnly ? null : <Key kinds={['answered', 'missed']} />}
          <div aria-hidden="true">
            <div className="chart-columns" style={place} data-many={steps.length > 14 || undefined}>
              {steps.map((one) => (
                <span key={one.key} className="chart-column" title={`${one.label}: ${words(one, kinds)}`}>
                  <b>{sum(one) || ''}</b>
                  {kinds.map((kind) =>
                    one[kind] === 0 ? null : (
                      <Link
                        key={kind}
                        href={listOf(one, kind)}
                        tabIndex={-1}
                        data-kind={kind}
                        style={{ height: `${(one[kind] / most) * 100}%` }}
                      />
                    ),
                  )}
                </span>
              ))}
            </div>
            <div className="chart-axis small muted" style={place}>
              {steps.map((one, i) => (
                <span key={one.key}>
                  {/* A phone has room for every second one of many. */}
                  {i % every === 0 ? (
                    <span data-spare={(labels > 7 && (i / every) % 2 === 1) || undefined}>{one.short}</span>
                  ) : null}
                </span>
              ))}
            </div>
          </div>
          <details>
            <summary>The numbers as a table</summary>
            <table className="chart-table">
              <caption className="sr-only">{title}</caption>
              <thead>
                <tr>
                  <th scope="col">{first}</th>
                  {missedOnly ? null : <th scope="col">Answered</th>}
                  <th scope="col">Missed</th>
                </tr>
              </thead>
              <tbody>
                {steps.map((one) => (
                  <tr key={one.key}>
                    <th scope="row">{one.label}</th>
                    {[...kinds].reverse().map((kind) => (
                      <td key={kind}>
                        <Count n={one[kind]} of={columnOf(kind)} whose={one.label} href={listOf(one, kind)} />
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </details>
        </>
      )}
    </section>
  );
}

const words = (one: Step, kinds: readonly ('missed' | 'answered')[]) =>
  [...kinds]
    .reverse()
    .map((kind) => counted(one[kind], columnOf(kind)))
    .join(', ');
