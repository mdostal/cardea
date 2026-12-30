// The ways into the meetings of each service (PANT-4311, s45-order): in which order they are tried, which are set up and
// what the others would need. A new order, and taking notes in one more service's meetings, decide who hears what is
// said, so each becomes a pending approval of its own that a signed-in person decides right here (D41, D110).
import { useCallback, useEffect, useState } from 'react';
import type { CallResult, Confirm } from '../api/client';
import type { MeetingWay, ServiceWaysRow } from '../api/operations';
import { useServices } from '../app/services';
import { Button } from '../components/Button';
import { ConfirmButton } from '../components/ConfirmButton';
import { Loading } from '../components/Loading';
import { StatusLine } from '../components/StatusLine';
import { MeetPanel } from '../meetings/MeetPanel';
import { WAY_LABELS } from '../meetings/way-labels';
import { Result, useSaved } from './saved';

const ALL = Object.keys(WAY_LABELS) as MeetingWay[];
/** Afterwards comes last, whatever is added. */
const added = (order: readonly MeetingWay[], way: MeetingWay): MeetingWay[] => {
  const last = order.filter((one) => one === 'afterwards');
  const rest = order.filter((one) => one !== 'afterwards');
  return way === 'afterwards' ? [...rest, way] : [...rest, way, ...last];
};
/** One place up; what is fetched afterwards stays behind every way that goes in. */
const raised = (order: readonly MeetingWay[], at: number): MeetingWay[] => {
  const next = [...order];
  next.splice(at - 1, 0, ...next.splice(at, 1));
  return next;
};

type Set = (key: string, value: string, confirm: Confirm) => Promise<CallResult<unknown>>;

function Service({
  row,
  services,
  set,
  changed,
}: {
  row: ServiceWaysRow;
  /** The services notes are taken in now. */
  services: readonly string[];
  set: Set;
  changed(): void;
}) {
  const now = row.ways.map(({ way }) => way);
  const [order, setOrder] = useState<readonly MeetingWay[]>(now);
  const { saved, run, clear } = useSaved();
  const notes = useSaved();
  const choose = (next: readonly MeetingWay[]) => {
    setOrder(next);
    clear();
  };
  const facts = new Map(row.ways.map((one) => [one.way, one]));
  const same = order.join() === now.join();
  const wanted = row.notes ? services.filter((one) => one !== row.service) : [...services, row.service];
  return (
    <section className="card settings-group" aria-label={row.name} data-setting={row.setting}>
      <h2>{row.name}</h2>
      <ol className="settings" aria-label={`Order for ${row.name}`}>
        {order.map((way, at) => {
          const fact = facts.get(way);
          return (
            <li className="setting" key={way} data-way={way}>
              <span className="setting-name">{WAY_LABELS[way]}</span>{' '}
              <span className="setting-value">
                {fact === undefined ? 'New in this order' : fact.set_up ? 'Set up' : 'Not set up, so it is skipped'}
              </span>
              {fact?.needs ? <p className="small muted">It needs: {fact.needs}</p> : null}
              {fact?.skipped_because ? <p className="small muted">{fact.skipped_because}</p> : null}
              {way === 'this_computer' ? (
                <p className="small muted">It never starts by itself: you are asked, and you start it.</p>
              ) : null}
              {at > 0 && way !== 'afterwards' ? (
                <Button
                  variant="quiet"
                  aria-label={`Try ${WAY_LABELS[way]} earlier`}
                  onClick={() => choose(raised(order, at))}
                >
                  Earlier
                </Button>
              ) : null}
              {order.length > 1 ? (
                <Button
                  variant="quiet"
                  aria-label={`Leave out ${WAY_LABELS[way]}`}
                  onClick={() => choose(order.filter((one) => one !== way))}
                >
                  Leave out
                </Button>
              ) : null}
            </li>
          );
        })}
      </ol>
      {ALL.some((way) => !order.includes(way)) ? (
        <details>
          <summary>Add another way</summary>
          {ALL.filter((way) => !order.includes(way)).map((way) => (
            <Button key={way} variant="quiet" onClick={() => choose(added(order, way))}>
              {WAY_LABELS[way]}
            </Button>
          ))}
        </details>
      ) : null}
      {row.offered && order.join() !== row.recommended.join() ? (
        <div data-offered={row.service}>
          <p className="small muted">
            A better order for {row.name} is ready: {row.recommended.map((way) => WAY_LABELS[way]).join(', then ')}.
            Nothing changes until you approve it.
          </p>
          <Button onClick={() => choose(row.recommended)}>Use that order</Button>
        </div>
      ) : null}
      {same ? null : (
        <ConfirmButton
          label="Ask for approval"
          run={async (confirm) => {
            await run(() => set(row.setting, order.join(','), confirm));
          }}
        />
      )}
      <Result saved={saved} changed={changed} />
      <p>
        {row.notes
          ? `“Take notes in my meetings” is for your ${row.name} meetings too.`
          : `“Take notes in my meetings” leaves your ${row.name} meetings out.`}
      </p>
      <ConfirmButton
        label={row.notes ? `Leave ${row.name} meetings out` : `Take notes in my ${row.name} meetings too`}
        run={async (confirm) => {
          await notes.run(() => set('meetings.notes_services', wanted.join(',') || 'none', confirm));
        }}
      />
      <Result saved={notes.saved} changed={changed} />
    </section>
  );
}

export function MeetingWays({ slug, set }: { slug: string; set: Set }) {
  const { client } = useServices();
  const [rows, setRows] = useState<ServiceWaysRow[] | null | undefined>(undefined);
  const load = useCallback(async () => {
    const shown = await client.call('meetings.ways', { slug });
    if (shown.kind === 'done') setRows(shown.data.services);
  }, [client, slug]);
  useEffect(() => {
    load().catch(() => setRows(null));
  }, [load]);
  if (rows === undefined) return <Loading what="ways" lines={6} />;
  if (rows === null) return <StatusLine tone="bad">The ways into your meetings could not be read.</StatusLine>;
  const services = rows.filter(({ notes }) => notes).map(({ service }) => service);
  return (
    <>
      <p className="small muted">
        One way at a time. The next one is tried when one fails, and never after somebody in the meeting said no. A
        change here takes effect only after a signed-in person approves it.
      </p>
      {rows.map((row) => (
        <Service
          key={`${row.service} ${row.ways.map(({ way }) => way).join()} ${row.notes}`}
          row={row}
          services={services}
          set={set}
          changed={() => void load().catch(() => setRows(null))}
        />
      ))}
      <MeetPanel slug={slug} />
    </>
  );
}
