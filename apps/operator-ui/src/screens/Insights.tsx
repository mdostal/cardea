// Insights (s34, PANT-3892): what each receptionist in the scope did in a time, from `insights.show`, with the same
// chooser, phone line and time as Conversations. Every number opens the conversations it counts, and the list there
// says the same number. One receptionist alone is not compared with anybody. What nothing records, or what is not
// counted yet, is said at the end and never drawn as 0. No word of a caller is on this page.
import { useState } from 'react';
import { Link, useSearchParams } from 'wouter';
import type { InsightCount, Insights } from '../api/operations';
import { useScope } from '../app/scope';
import { useServices } from '../app/services';
import { Button } from '../components/Button';
import { EmptyState } from '../components/EmptyState';
import { Failed, Loading } from '../components/Loading';
import { StatusLine } from '../components/StatusLine';
import { Columns, type Step, WhoBars } from '../insights/Charts';
import {
  against,
  type Column,
  columnOf,
  counted,
  DID,
  NOT_COUNTED,
  NOT_RECORDED,
  type Sorting,
  sorted,
  WENT,
  WITHHELD,
} from '../insights/figures';
import { FiguresList, FiguresTable, type Opens } from '../insights/Tables';
import { browserZone, hourWords } from '../records/filters';
import { DURING, LineAndWhen } from '../records/LineAndWhen';
import { Partly, useNotRead } from '../records/ListParts';
import { boundsOf, type Period, periodOf } from '../records/period';
import { useLines } from '../records/useLines';
import { usePages } from '../records/usePages';

const systemNow = () => new Date();

/** The time on the page when nothing else is asked for: a week says something, one day often does not. */
const USUAL: Period = 'week';
const TILES: readonly InsightCount[] = ['calls', 'missed', 'people', 'follow_ups'];

const pad = (n: number) => String(n).padStart(2, '0');
/** The day of a moment as the address has it, by the clock of this browser. */
const dayOf = (date: Date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
const dayWords = (date: Date, more: Intl.DateTimeFormatOptions = {}) =>
  date.toLocaleDateString([], { month: 'short', day: 'numeric', ...more });

/** Which stretch the figures are held against, to the hour when it stops in the middle of a day. */
function beforeWords({ since, until }: NonNullable<Insights['before']>): string {
  const [from, to] = [new Date(since), new Date(until)];
  const last = new Date(to.getTime() - 1);
  const cut = to.getHours() + to.getMinutes() > 0;
  const days = dayOf(from) === dayOf(last) ? dayWords(from) : `${dayWords(from)} to ${dayWords(last)}`;
  return `“Before” is ${days}${cut ? `, until ${to.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}` : ''}.`;
}

function stepsOf({ step, parts }: Insights['over_time']): Step[] {
  return parts.map(({ since, until, answered, missed }) => {
    const from = new Date(since);
    const last = new Date(Date.parse(until) - 1);
    const label =
      step === 'day'
        ? dayWords(from, { weekday: 'short' })
        : step === 'month'
          ? from.toLocaleDateString([], { month: 'long', year: 'numeric' })
          : `${dayWords(from)} to ${dayWords(last)}`;
    const short =
      step === 'month'
        ? from.toLocaleDateString([], { month: 'short' })
        : step === 'day' && parts.length <= 7
          ? from.toLocaleDateString([], { weekday: 'short' })
          : dayWords(from);
    return { key: since, short, label, answered, missed, filters: { when: 'own', from: dayOf(from), to: dayOf(last) } };
  });
}

const hoursOf = (hours: Insights['by_hour']): Step[] =>
  hours.map(({ from_hour: from, to_hour: to, answered, missed }) => ({
    key: String(from),
    short: hourWords(from),
    label: `${hourWords(from)} to ${hourWords(to % 24)}`,
    answered,
    missed,
    filters: { hours: `${from}-${to}` },
  }));

const STEP_TITLE = { day: 'Calls per day', week: 'Calls per week', month: 'Calls per month' } as const;
const STEP_NAME = { day: 'Day', week: 'Week', month: 'Month' } as const;

function NotHere({ codes }: { codes: readonly string[] }) {
  const said = (words: Readonly<Record<string, string>>) => codes.flatMap((code) => words[code] ?? []);
  const sentence = (words: readonly string[]) => {
    const all = new Intl.ListFormat('en').format(words);
    return `${all.charAt(0).toUpperCase()}${all.slice(1)}.`;
  };
  const [uncounted, unrecorded] = [said(NOT_COUNTED), said(NOT_RECORDED)];
  return (
    <section className="not-here" aria-labelledby="not-here">
      <h2 id="not-here">Not on this page</h2>
      <dl>
        {uncounted.length > 0 ? (
          <div>
            <dt>Not counted yet</dt>
            <dd>{sentence(uncounted)}</dd>
          </div>
        ) : null}
        {unrecorded.length > 0 ? (
          <div>
            <dt>Not recorded</dt>
            <dd>{sentence(unrecorded)}</dd>
          </div>
        ) : null}
        <div>
          <dt>Left out</dt>
          <dd>Tests on the Talk page and in the terminal. A test you make by ringing the number counts as a call.</dd>
        </div>
      </dl>
      <p className="small muted">
        A conversation counts on the day it ended, by the clock of this browser. A score goes when its transcript is
        deleted, and a receptionist you removed took its conversations with it.
      </p>
    </section>
  );
}

function NothingYet({ phone }: { phone: boolean }) {
  return (
    <EmptyState title="Nothing to show yet" level={2}>
      After the first call you see here who answered and what came of it: calls, missed calls, messages, bookings and
      the time talked, for each receptionist.{' '}
      {phone ? null : (
        <>
          <Link href="/numbers">Get a phone number</Link>, or{' '}
        </>
      )}
      <Link href="/talk">{phone ? 'Talk to it yourself' : 'talk to it yourself'}</Link> first. Test talks are not
      counted.
    </EmptyState>
  );
}

function Figures({ data, opens }: { data: Insights; opens: Opens }) {
  const scope = useScope();
  const [sorting, setSorting] = useState<Sorting>(null);
  const { figures, before } = data.total;
  // In the order of the row of faces, not of the short names.
  const order = scope.chosen.map(({ slug }) => slug);
  const rows = data.receptionists
    .map((one) => ({ slug: one.receptionist, figures: one.figures }))
    .sort((a, b) => order.indexOf(a.slug) - order.indexOf(b.slug));
  const shown = sorted(rows, sorting);
  const did = DID.filter((one) => !one.rare || figures[one.key] > 0);
  const several = scope.chosen.length > 1;
  const onSort = (by: NonNullable<Sorting>['by']) =>
    setSorting((old) => (old?.by !== by ? { by, most: true } : old.most ? { by, most: false } : null));
  const table = { rows: shown, total: figures, opens, sorting, onSort, min: data.min_scored };
  const alone = { figures, opens, min: data.min_scored };
  const tile = (one: Column) => {
    const n = figures[one.key];
    const compared =
      one.key === 'follow_ups'
        ? figures.follow_ups_late > 0
          ? `${figures.follow_ups_late} late`
          : 'None late'
        : before
          ? against(n, before[one.key])
          : null;
    return (
      <li key={one.key}>
        <Link href={opens(scope.who, one.filters)} data-figure={one.key}>
          {one.label} <strong>{n}</strong>
          {compared ? <span className="small muted"> {compared}</span> : null}
        </Link>
      </li>
    );
  };
  return (
    <>
      <ul className="figure-tiles">{TILES.map((key) => tile(columnOf(key)))}</ul>
      <p className="small muted compared">
        {data.before && before
          ? beforeWords(data.before)
          : data.period.since
            ? 'Nothing was kept from the time before, so there is nothing to compare with.'
            : null}
        {figures.withheld > 0 ? (
          <>
            {' '}
            <Link href={opens(scope.who, WITHHELD.filters)}>{counted(figures.withheld, WITHHELD)}</Link> with the number
            withheld {figures.withheld === 1 ? 'is' : 'are'} not in People.
          </>
        ) : null}
      </p>
      {several ? (
        <>
          <section aria-labelledby="who-did">
            <h2 id="who-did">Who did what</h2>
            <WhoBars rows={shown} opens={opens} />
            <FiguresTable caption="Who did what" columns={did} extra="talked_seconds" {...table} />
          </section>
          <section aria-labelledby="how-it-went">
            <h2 id="how-it-went">How it went</h2>
            <FiguresTable caption="How it went" columns={WENT} extra="score" {...table} />
          </section>
        </>
      ) : (
        <>
          <section aria-labelledby="who-did">
            <h2 id="who-did">What happened</h2>
            <FiguresList columns={did} extra="talked_seconds" {...alone} />
          </section>
          <section aria-labelledby="how-it-went">
            <h2 id="how-it-went">How it went</h2>
            <FiguresList columns={WENT} extra="score" {...alone} />
          </section>
        </>
      )}
      <p className="small muted">
        A score is an average out of 100, shown from {data.min_scored} scored conversations on. “Booked” is a booking
        made in the conversation that still stands.
      </p>
      <div className="charts">
        {data.over_time.parts.length > 1 ? (
          <Columns
            title={STEP_TITLE[data.over_time.step]}
            first={STEP_NAME[data.over_time.step]}
            steps={stepsOf(data.over_time)}
            opens={opens}
          />
        ) : null}
        <Columns title="Missed calls by hour" first="Hours" steps={hoursOf(data.by_hour)} missedOnly opens={opens} />
      </div>
    </>
  );
}

export function InsightsScreen({ now = systemNow }: { now?: () => Date }) {
  const { client } = useServices();
  const scope = useScope();
  const lines = useLines();
  const [params, setParams] = useSearchParams();
  const line = params.get('line');
  const period = params.has('when') ? periodOf(params.get('when')) : USUAL;
  const [from, to] = [params.get('from') ?? '', params.get('to') ?? ''];
  const slugs = scope.chosen.map((one) => one.slug);
  const bounds = boundsOf(period, { from, to }, now());
  const asked = { ...(line ? { line } : {}), ...bounds, time_zone: browserZone() };

  const read = usePages<Insights & { next: null }>(slugs.join(' '), JSON.stringify(asked), async () => {
    if (slugs.length === 0) return new Promise<never>(() => {});
    const result = await client.call('insights.show', { slugs, ...asked });
    if (result.kind !== 'done') throw new Error('not read');
    return { ...result.data, next: null };
  });
  const { pages, retry } = read;
  const data = pages?.[0];
  const notRead = useNotRead(pages);
  const none = data !== undefined && slugs.every((slug) => data.not_read.includes(slug));

  const set = (change: Partial<Record<'line' | 'when' | 'from' | 'to', string | null>>) =>
    setParams(
      (old) => {
        const next = new URLSearchParams(old);
        for (const [key, value] of Object.entries(change)) {
          if (!value) next.delete(key);
          else next.set(key, value);
        }
        return next;
      },
      { replace: true, state: window.history.state },
    );
  // The time and the line of this page go along; a step of a chart has a time of its own.
  const time: Record<string, string> =
    period === 'any'
      ? {}
      : { when: period, ...(from && period === 'own' ? { from } : {}), ...(to && period === 'own' ? { to } : {}) };
  const opens: Opens = (who, filters) =>
    scope.listOf(who, { ...(line ? { line } : {}), ...(filters.when ? {} : time), ...filters });

  const nothing = data !== undefined && data.total.figures.conversations === 0;
  const lineName = lines.find((one) => one.id === line)?.name;
  return (
    <section aria-labelledby="screen-title" className="insights">
      <h1 id="screen-title">Insights{scope.several ? <span className="title-scope"> {scope.name}</span> : null}</h1>
      {scope.gone ? (
        <StatusLine tone="info">{`That receptionist is not here. This is ${scope.name}.`}</StatusLine>
      ) : null}
      <div className="filters">
        <LineAndWhen line={line} period={period} from={from} to={to} lines={lines} set={set} />
      </div>
      {read.failed || none ? (
        <Failed retry={retry}>The figures could not be read. Nothing is lost.</Failed>
      ) : notRead ? (
        <Partly who={notRead} retry={retry} />
      ) : null}
      {data === undefined && !read.failed ? <Loading what="the figures" lines={6} /> : null}
      {data && !none ? (
        <div className="insights-body" aria-busy={read.busy}>
          <p className="sr-only" role="status">
            {scope.several ? `${scope.name}, ` : ''}
            {counted(data.total.figures.conversations, columnOf('conversations'))}
          </p>
          {!nothing ? (
            <Figures data={data} opens={opens} />
          ) : data.period.first_at === null && line === null ? (
            <NothingYet phone={lines.length > 0} />
          ) : (
            <EmptyState
              title={`No conversations${lineName ? ` on ${lineName}` : ''}${DURING[period] ?? ''}.`}
              level={2}
            >
              <Button variant="secondary" onClick={() => set({ when: 'any', line: null, from: null, to: null })}>
                Show everything
              </Button>
            </EmptyState>
          )}
          <NotHere codes={data.not_counted} />
        </div>
      ) : null}
    </section>
  );
}
