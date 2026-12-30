// Everyone who called, each once (s34, PANT-3817): the names they gave, their number, how many calls, when last and who
// answered, from `conversations.people`. A person is never joined across two companies. Calls with a withheld number
// cannot be told apart, so they are one line and nobody. A press shows that person's conversations.

import type { ReactNode } from 'react';
import { OperationError } from '../api/client';
import { type CallerSummary, type ConversationFilter, type Untrusted, untrustedAt } from '../api/operations';
import { HandledBy } from '../app/Face';
import { rowProps } from '../app/rows';
import { useScope } from '../app/scope';
import { useServices } from '../app/services';
import { Button } from '../components/Button';
import { EmptyState } from '../components/EmptyState';
import { Failed, Loading } from '../components/Loading';
import { UntrustedCard, UntrustedText } from '../components/UntrustedText';
import { CALLS_MARK } from '../records/CallRow';
import { dayAndTime } from '../records/ConversationRow';
import type { Filters } from '../records/filters';
import { LoadMore, Partly, useNotRead } from '../records/ListParts';
import { when } from '../records/text';
import { usePages } from '../records/usePages';
import { readable } from './PhoneLine';

type Words = Untrusted[string];

interface Caller {
  row: CallerSummary;
  names: Words[];
  number?: Words;
  listed?: Words;
  company?: Words;
}

interface PeoplePage {
  callers: Caller[];
  total: number;
  withheld: { calls: number; last_at: string | null };
  next: string | null;
  not_read: string[];
}

const calls = (n: number) => (n === 1 ? '1 call' : `${n} calls`);

function CallerRow({
  caller,
  now,
  by,
  company,
  onOpen,
}: {
  caller: Caller;
  now: Date;
  by: boolean;
  /** The company they called, when several are listed together. */
  company: boolean;
  onOpen(words: string): void;
}) {
  const { row, names, number, listed } = caller;
  const [name, ...others] = names;
  const { day, time } = dayAndTime(row.last_at, now);
  // By the number when there is one: a name may be that of two people.
  const words = number?.text ?? name?.text ?? listed?.text ?? '';
  const inside = (
    <>
      <span className="convo-who">
        <strong className="convo-name">
          {name ? (
            <UntrustedText {...name} label="Caller" inline bare />
          ) : listed?.text ? (
            <>
              Listed as <UntrustedText {...listed} label="Listed as" inline bare />
            </>
          ) : (
            'Gave no name'
          )}
        </strong>
        <span className="small muted convo-number">{number?.text ? readable(number.text) : 'Number not kept'}</span>
      </span>
      <span className="convo-about">
        {others.length > 0 ? (
          <span className="small muted">
            Also{' '}
            {others.map((other, i) => (
              <span key={other.text}>
                {i > 0 ? ', ' : ''}
                <UntrustedText {...other} label="Caller" inline bare />
              </span>
            ))}
          </span>
        ) : null}
        {company && caller.company ? <span className="small muted">Called {caller.company.text}</span> : null}
      </span>
      {by ? (
        <span className="reached">
          {row.receptionists.slice(0, 3).map((slug) => (
            <HandledBy key={slug} slug={slug} />
          ))}
          {row.receptionists.length > 3 ? (
            <span className="small muted">and {row.receptionists.length - 3} more</span>
          ) : null}
        </span>
      ) : null}
      <strong className="convo-end plain">{calls(row.calls)}</strong>
      <time className="convo-time small muted" dateTime={row.last_at} title={when(row.last_at, now)}>
        <span className="sr-only">Last </span>
        <span>{day} </span>
        <span>{time}</span>
      </time>
    </>
  );
  return (
    <li className="convo" data-caller={row.contact_id} {...rowProps()}>
      {words === '' ? (
        <div className="convo-still">{inside}</div>
      ) : (
        <button type="button" className="convo-open" onClick={() => onOpen(words)}>
          {inside}
        </button>
      )}
    </li>
  );
}

export function People({
  filters,
  head,
  slugs,
  asked,
  now,
  none,
}: {
  filters: Filters;
  /** The line over the list, with the count. */
  head(said: ReactNode): ReactNode;
  slugs: string[];
  asked: ConversationFilter;
  now: Date;
  /** The sentence for nobody found. */
  none: string;
}) {
  const { client } = useServices();
  const { company, several } = useScope();
  const list = usePages<PeoplePage>(slugs.join(' '), JSON.stringify(asked), async (cursor) => {
    if (slugs.length === 0) return new Promise<never>(() => {});
    const result = await client.call('conversations.people', { slugs, ...asked, ...(cursor ? { cursor } : {}) });
    if (result.kind !== 'done') throw new Error('not read');
    const { data, untrusted } = result;
    return {
      ...data,
      callers: data.people.map((row, i) => {
        const at = (field: string) => untrustedAt(untrusted, `people[${i}].${field}`);
        return {
          row,
          names: row.names.flatMap((_, n) => at(`names[${n}].name`) ?? []),
          number: at('caller_number'),
          listed: at('listed_as'),
          company: at('company'),
        };
      }),
    };
  });
  const { pages } = list;
  const first = pages?.[0];
  const notRead = useNotRead(pages);
  const callers = pages?.flatMap((page) => page.callers) ?? [];
  const withheld = first?.withheld;
  const all = first !== undefined && slugs.every((slug) => first.not_read.includes(slug));

  if (list.failed && list.error instanceof OperationError && list.error.code === 'forbidden')
    return (
      <>
        {head(null)}
        <EmptyState title="Hidden for this device" level={2}>
          This device may not read names and numbers. Sign in with one that may.
        </EmptyState>
      </>
    );
  const count =
    first && !all
      ? `${first.total === 1 ? '1 person' : `${first.total} people`}${notRead ? `, without ${notRead}` : ''}`
      : null;
  return (
    <>
      {head(count)}
      {list.failed || all ? (
        <Failed retry={list.retry}>Who called could not be read. Nothing is lost.</Failed>
      ) : notRead ? (
        <Partly who={notRead} retry={list.retry} />
      ) : null}
      {pages === null && !list.failed ? <Loading what="people" lines={5} shape="rows" /> : null}
      {callers.length > 0 ? (
        <UntrustedCard mark={CALLS_MARK}>
          <ul
            className="convos people"
            aria-label="People who called"
            aria-busy={list.busy}
            data-several={slugs.length > 1 || undefined}
          >
            {callers.map((caller) => (
              <CallerRow
                key={`${caller.row.contact_id} ${caller.row.receptionists[0]}`}
                caller={caller}
                now={now}
                by={slugs.length > 1}
                company={several && company === null}
                onOpen={filters.look}
              />
            ))}
          </ul>
        </UntrustedCard>
      ) : null}
      <LoadMore list={list} />
      {withheld && withheld.calls > 0 ? (
        <p className="people-withheld small muted">
          {withheld.calls === 1
            ? '1 call with the number withheld, which is not counted as a person.'
            : `${withheld.calls} calls with the number withheld. They cannot be told apart, so they are not counted as people.`}
        </p>
      ) : null}
      {callers.some(({ number }) => !number?.text) ? (
        <p className="small muted">
          "Number not kept" is for calls from before Cardea kept numbers, or past the time it keeps them.
        </p>
      ) : null}
      {first && !all && callers.length === 0 && !withheld?.calls ? (
        <EmptyState title={filters.narrowed ? none : 'Nobody has called yet'} level={2}>
          {filters.narrowed ? (
            <Button variant="secondary" onClick={filters.clear}>
              Clear the filters
            </Button>
          ) : null}
        </EmptyState>
      ) : null}
    </>
  );
}
