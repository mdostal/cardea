// The people a receptionist has talked to (PANT-3425), newest first, so the operator finds a person by name, number or
// email instead of by an id. From `contacts.list`; everything in a row is what the person gave, so the list carries
// the one mark and draws it as text only. A row opens the person's card.
import { useEffect, useState } from 'react';
import { Link } from 'wouter';
import { type PersonRow, type Untrusted, untrustedAt } from '../api/operations';
import { rowProps } from '../app/rows';
import { useServices } from '../app/services';
import { Button } from '../components/Button';
import { EmptyState } from '../components/EmptyState';
import { Failed, Loading } from '../components/Loading';
import { UntrustedCard, UntrustedText } from '../components/UntrustedText';
import { whenInList } from '../records/text';

const PAGE = 50;
const MAX = 200;
/** How long typing rests before the list is asked again. */
const SEARCH_MS = 250;

interface Listed {
  people: readonly PersonRow[];
  total: number;
  untrusted: Untrusted;
}

function Person({ person, at, untrusted }: { person: PersonRow; at: string; untrusted: Untrusted }) {
  const names = person.names.flatMap((_, n) => untrustedAt(untrusted, `${at}.names[${n}].name`) ?? []);
  const reach = [untrustedAt(untrusted, `${at}.phone`), untrustedAt(untrusted, `${at}.email`)];
  return (
    <li className="call-row" data-contact={person.contact_id} {...rowProps()}>
      <Link href={`/contacts/${encodeURIComponent(person.contact_id)}`}>
        <strong className="call-who">
          {names[0] ? <UntrustedText {...names[0]} label="Name" inline bare /> : 'No name given'}
        </strong>
        <time dateTime={person.last_at}>{whenInList(person.last_at)}</time>
        {names.length > 1 ? (
          <span className="call-about small">
            Also{' '}
            {names.slice(1).map((name, n) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: the names come once, newest first.
              <span key={n}>
                {n > 0 ? ', ' : ''}
                <UntrustedText {...name} label="Name" inline bare />
              </span>
            ))}
          </span>
        ) : null}
        <span className="call-meta small muted">
          {reach.map((value, n) =>
            value?.text ? (
              <UntrustedText
                key={n === 0 ? 'phone' : 'email'}
                {...value}
                label={n === 0 ? 'Phone' : 'Email'}
                inline
                bare
              />
            ) : null,
          )}
          <span>{person.conversations === 1 ? '1 conversation' : `${person.conversations} conversations`}</span>
          {person.level ? <span className="badge info">{person.level}</span> : null}
        </span>
      </Link>
    </li>
  );
}

export function ContactList({ slug }: { slug: string }) {
  const { client } = useServices();
  const [typed, setTyped] = useState('');
  const [search, setSearch] = useState('');
  const [limit, setLimit] = useState(PAGE);
  const [listed, setListed] = useState<Listed | null>(null);
  const [failed, setFailed] = useState(false);
  const [round, setRound] = useState(0);

  useEffect(() => {
    const timer = setTimeout(() => setSearch(typed.trim()), SEARCH_MS);
    return () => clearTimeout(timer);
  }, [typed]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `round` changes only to read the list again.
  useEffect(() => {
    let live = true;
    setFailed(false);
    client.call('contacts.list', { slug, limit, ...(search === '' ? {} : { search }) }).then(
      (result) => {
        if (!live || result.kind !== 'done') return;
        setListed({ people: result.data.people, total: result.data.total, untrusted: result.untrusted });
      },
      () => live && setFailed(true),
    );
    return () => {
      live = false;
    };
  }, [client, slug, search, limit, round]);

  return (
    <div className="stack">
      <label className="filter-search">
        <span className="small muted">Find a person </span>
        <input
          className="field"
          type="search"
          placeholder="Name, number or email"
          value={typed}
          onChange={(event) => setTyped(event.target.value)}
        />
      </label>
      {failed ? <Failed retry={() => setRound((n) => n + 1)}>The people could not be read.</Failed> : null}
      {listed === null && !failed ? <Loading what="people" lines={5} shape="rows" /> : null}
      {listed && listed.people.length === 0 ? (
        search === '' ? (
          <EmptyState title="Nobody yet">
            People show up here after their first conversation, with the name and number they gave.{' '}
            <Link href="/talk">Talk to it yourself</Link> to see one.
          </EmptyState>
        ) : (
          <EmptyState title="Nobody matches">Try part of the name, the number or the email address.</EmptyState>
        )
      ) : null}
      {listed && listed.people.length > 0 ? (
        <>
          <UntrustedCard mark="As the person gave it">
            <ul className="calls" aria-label="People">
              {listed.people.map((person, i) => (
                <Person key={person.contact_id} person={person} at={`people[${i}]`} untrusted={listed.untrusted} />
              ))}
            </ul>
          </UntrustedCard>
          {listed.total > listed.people.length ? (
            <p className="small muted">
              Showing {listed.people.length} of {listed.total}.{' '}
              {limit < MAX ? (
                <Button variant="secondary" onClick={() => setLimit((n) => Math.min(MAX, n + PAGE))}>
                  Show more
                </Button>
              ) : (
                'Search to find someone further back.'
              )}
            </p>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
