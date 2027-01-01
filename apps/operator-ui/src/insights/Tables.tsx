// The figures of Insights as tables, one line per receptionist and one for all together, or as a list for one alone
// (PANT-3892). Every number is a link to the conversations it counts. A plain 0 has nothing to open.
import type { ReactNode } from 'react';
import { Link } from 'wouter';
import type { InsightFigures } from '../api/operations';
import { Face } from '../app/Face';
import { useReceptionists } from '../app/receptionists';
import { twoLines, useScope } from '../app/scope';
import { type Column, counted, type Row, SCORED, type Sorting, talked } from './figures';

/** The address of the conversations behind a number, for one of the page's receptionists or all of them. */
export type Opens = (who: string, filters: Readonly<Record<string, string>>) => string;

export function Count({
  n,
  of,
  whose,
  href,
}: {
  n: number;
  of: Pick<Column, 'one' | 'many'>;
  whose: string;
  href: string;
}) {
  if (n === 0) return <span className="none">0</span>;
  return (
    <Link href={href} aria-label={`${counted(n, of)}, ${whose}`}>
      {n}
    </Link>
  );
}

interface Shown {
  who: string;
  whose: string;
  figures: InsightFigures;
  opens: Opens;
}

function Talked({ who, whose, figures, opens }: Shown) {
  if (figures.talked_seconds === 0) return <span className="none">0</span>;
  const words = talked(figures.talked_seconds);
  return (
    <Link
      href={opens(who, {})}
      aria-label={`${words} in ${counted(figures.conversations, { one: 'conversation', many: 'conversations' })}, ${whose}`}
    >
      {words}
    </Link>
  );
}

/** The average from `min` scored conversations on; below that only how many there are. */
function Score({ who, whose, figures, opens, min }: Shown & { min: number }) {
  const { score, scored } = figures;
  if (scored === 0) return <span className="none">None scored</span>;
  const list = opens(who, SCORED.filters);
  if (score === null)
    return (
      <Link href={list} className="small">
        {scored} of {min}
        <span className="sr-only"> scored conversations, too few for a score, {whose}</span>
      </Link>
    );
  return (
    <Link href={list}>
      {score} <span className="small">over {scored}</span>
      <span className="sr-only"> scored conversations, {whose}</span>
    </Link>
  );
}

type Extra = 'talked_seconds' | 'score';
const EXTRA: Readonly<Record<Extra, string>> = { talked_seconds: 'Time talked', score: 'Score' };

export function FiguresTable({
  caption,
  columns,
  extra,
  min,
  rows,
  total,
  opens,
  sorting,
  onSort,
}: {
  caption: string;
  columns: readonly Column[];
  /** The last column, which is no count. */
  extra: Extra;
  min: number;
  rows: readonly Row[];
  total: InsightFigures;
  opens: Opens;
  sorting: Sorting;
  onSort(by: NonNullable<Sorting>['by']): void;
}) {
  const { who, href, name } = useScope();
  const { list, nameOf } = useReceptionists();
  const head = (key: NonNullable<Sorting>['by'], label: string) => {
    const on = sorting?.by === key;
    return (
      <th key={key} scope="col" aria-sort={on ? (sorting.most ? 'descending' : 'ascending') : undefined}>
        <button type="button" onClick={() => onSort(key)}>
          {label}
          <span className="sort-mark" aria-hidden="true">
            {on ? (sorting.most ? '↓' : '↑') : ''}
          </span>
        </button>
      </th>
    );
  };
  const cells = (of: string, whose: string, figures: InsightFigures): ReactNode => (
    <>
      {columns.map((one) => (
        <td key={one.key} data-label={one.label} data-figure={one.key}>
          <Count n={figures[one.key]} of={one} whose={whose} href={opens(of, one.filters)} />
        </td>
      ))}
      <td data-label={EXTRA[extra]} data-figure={extra}>
        {extra === 'score' ? (
          <Score who={of} whose={whose} figures={figures} opens={opens} min={min} />
        ) : (
          <Talked who={of} whose={whose} figures={figures} opens={opens} />
        )}
      </td>
    </>
  );
  return (
    <div className="figures-scroll">
      <table className="figures">
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr>
            <th scope="col">Receptionist</th>
            {columns.map((one) => head(one.key, one.label))}
            {head(extra, EXTRA[extra])}
          </tr>
        </thead>
        <tbody>
          {rows.map(({ slug, figures }) => {
            const one = list?.find((receptionist) => receptionist.slug === slug);
            const { name: first, job } = one ? twoLines(one) : { name: nameOf(slug), job: '' };
            return (
              <tr key={slug} data-of={slug}>
                <th scope="row">
                  <Link href={href(slug)}>
                    {one ? <Face one={one} small /> : null}
                    <span>
                      {first}
                      {job ? (
                        <>
                          <span className="sr-only">, </span>
                          <small className="muted">{job}</small>
                        </>
                      ) : null}
                      <span className="sr-only">, only these figures</span>
                    </span>
                  </Link>
                </th>
                {cells(slug, nameOf(slug), figures)}
              </tr>
            );
          })}
          <tr className="together" data-of="together">
            <th scope="row">Together</th>
            {cells(who, name, total)}
          </tr>
        </tbody>
      </table>
    </div>
  );
}

/** One receptionist: nothing to compare with, so each figure is a line of its own. */
export function FiguresList({
  columns,
  extra,
  min,
  figures,
  opens,
}: {
  columns: readonly Column[];
  extra: Extra;
  min: number;
  figures: InsightFigures;
  opens: Opens;
}) {
  const { who, name } = useScope();
  const shown = { who, whose: name, figures, opens };
  return (
    <dl className="figures-list">
      {columns.map((one) => (
        <div key={one.key} data-figure={one.key}>
          <dt>{one.label}</dt>
          <dd>
            <Count n={figures[one.key]} of={one} whose={name} href={opens(who, one.filters)} />
          </dd>
        </div>
      ))}
      <div data-figure={extra}>
        <dt>{EXTRA[extra]}</dt>
        <dd>{extra === 'score' ? <Score {...shown} min={min} /> : <Talked {...shown} />}</dd>
      </div>
    </dl>
  );
}
