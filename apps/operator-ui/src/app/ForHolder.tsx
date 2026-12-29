// Opens a record with the receptionist that has it (s34, PANT-3817). A link written now says whose it is (`?of=`). An
// older one does not: the service is asked once which receptionist in reach holds the id, so a call opens whoever is on
// screen. The page then works with that receptionist, as every page of one record does.
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { useLocation, useSearch } from 'wouter';
import { EmptyState } from '../components/EmptyState';
import { Loading } from '../components/Loading';
import { useLiveNow } from './live-now';
import { useReceptionists } from './receptionists';
import { RECORD_PAGE, useScope } from './scope';
import { useSelection, useServices } from './services';

export function ForHolder({ children }: { children: ReactNode }) {
  const { client } = useServices();
  const { several } = useScope();
  const { list } = useReceptionists();
  const { slug, select } = useSelection();
  const { conversations } = useLiveNow();
  const [location, navigate] = useLocation();
  const search = useSearch();
  const of = new URLSearchParams(search).get('of');
  const here = (one: string | null) => list?.some((receptionist) => receptionist.slug === one) === true;
  const record = RECORD_PAGE.exec(location)?.[0] ?? null;
  /** The first address of this tab came from outside; a link followed in the app is of the one on screen. */
  const first = useRef(record);
  const [holders, setHolders] = useState<Readonly<Record<string, string | 'nobody' | 'unknown'>>>({});

  const known = record === null ? undefined : holders[record];
  // One that goes on now is not stored yet: the stream says whose it is (a push opens `/live/<id>` without `of`).
  const going = record?.startsWith('/live/')
    ? conversations.find((one) => one.id === decodeURIComponent(record.split('/')[2] ?? ''))?.receptionist
    : undefined;
  const holder = here(of) ? of : (going ?? known);
  const ask = several && record !== null && holder === undefined && record === first.current;

  useEffect(() => {
    if (!ask || record === null) return;
    let live = true;
    const say = (found: string) => live && setHolders((old) => ({ ...old, [record]: found }));
    client.call('conversations.find', { id: decodeURIComponent(record.split('/')[2] ?? '') }).then(
      (result) => {
        if (result.kind !== 'done') return say('unknown');
        const found = result.data.held_by[0]?.receptionist;
        say(found ?? (result.data.not_read.length > 0 ? 'unknown' : 'nobody'));
      },
      () => say('unknown'),
    );
    return () => {
      live = false;
    };
  }, [ask, record, client]);

  // Followed inside the app: remembered, so Back finds it again after another receptionist was chosen.
  useEffect(() => {
    if (!several || record === null || holder !== undefined || ask || slug === null) return;
    setHolders((old) => ({ ...old, [record]: slug }));
  }, [several, record, holder, ask, slug]);

  const to = several && holder !== undefined && here(holder) && holder !== slug ? holder : null;
  useEffect(() => {
    if (to !== null) select(to);
  }, [to, select]);

  // An old link gets its receptionist written in, so it can be sent on.
  const missing = record !== null && record === first.current && here(known ?? null) && !here(of) ? known : null;
  useEffect(() => {
    if (!missing) return;
    const params = new URLSearchParams(search);
    params.set('of', missing);
    navigate(`${location}?${params}`, { replace: true });
  }, [missing, search, location, navigate]);

  // A list of several is on its way, or whose record this is: never the page of the wrong one meanwhile.
  if (ask || to !== null) return <Loading what="the page" lines={6} />;
  if (several && known === 'nobody' && !here(of) && record?.startsWith('/calls/'))
    return (
      <section aria-labelledby="screen-title">
        <h1 id="screen-title">Conversation</h1>
        <EmptyState title="Nobody here has this conversation" level={2} />
      </section>
    );
  return children;
}
