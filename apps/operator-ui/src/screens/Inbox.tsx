// The Inbox (PANT-2943, S13.12): one card per inbound thread the selected receptionist triaged, from
// `inbound.list`, in three sections: to handle (new threads and waiting drafts), sent, and quarantine.
// Each card can approve or edit its draft (`replies.approve`, `replies.edit`), take the thread over or
// hand it back (`threads.owner.set`), quarantine it (`quarantine.add`, with its confirmation) or release
// it (`quarantine.release`). Taking over, handing back and releasing wait for a person at a terminal
// (D41): they create a pending approval, which the person decides on the card (D110). What a card shows afterwards is
// what `inbound.list` says, read again after each action and whenever the event stream reports triage,
// an owner change or a channel note for this receptionist. Held booking requests come first (PANT-3416). Below them, the install desk backlog
// (S13.19) needs a device paired for the whole install.
import { useCallback, useEffect, useRef, useState } from 'react';
import type { CallResult } from '../api/client';
import { type InboxThreadRow, type Untrusted, untrustedAt } from '../api/operations';
import { useSelection, useServices } from '../app/services';
import { EmptyState } from '../components/EmptyState';
import { StatusLine } from '../components/StatusLine';
import { DeskBacklog } from '../inbox/DeskBacklog';
import { DeskReport } from '../inbox/DeskReport';
import { HeldBookings } from '../inbox/HeldBookings';
import { type InboxAct, InboxCard } from '../inbox/InboxCard';
import { LANES } from '../inbox/text';
import { refusal } from '../meetings/text';
import { threadKey, useValueRatings } from '../value/ValueReasons';

export const INBOX_PATH = '/inbox';

/** Event types after which the list is read again. */
export const INBOX_EVENTS: ReadonlySet<string> = new Set([
  'triage.routed',
  'triage.quarantined',
  'thread.owner_changed',
  'channel.note',
  'session.ended',
]);
const RELOAD_MS = 250;
const LIMIT = 100;

type Loaded =
  | { kind: 'loading' }
  | { kind: 'failed'; message: string }
  | { kind: 'ready'; threads: InboxThreadRow[]; untrusted: Untrusted };

const keyOf = (row: InboxThreadRow, thread: string) => `${row.connection}\u0000${thread}`;

export function Inbox() {
  const { client, openStream } = useServices();
  const { slug } = useSelection();
  const [loaded, setLoaded] = useState<Loaded>({ kind: 'loading' });
  const [busy, setBusy] = useState<string | null>(null);
  const [pending, setPending] = useState<Record<string, string>>({});
  const [outcomes, setOutcomes] = useState<Record<string, { tone: 'ok' | 'bad'; text: string }>>({});
  const [notice, setNotice] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // s21: the value rating of each thread, loaded again with the inbox.
  const ratings = useValueRatings(slug, 'thread', loaded);

  const reload = useCallback(
    async (current: string, quiet = false) => {
      if (!quiet) setLoaded({ kind: 'loading' });
      try {
        const res = await client.call('inbound.list', { slug: current, limit: LIMIT });
        if (res.kind === 'done') setLoaded({ kind: 'ready', threads: res.data.threads, untrusted: res.untrusted });
      } catch (error) {
        if (!quiet) setLoaded({ kind: 'failed', message: refusal(error, 'Could not load the inbox.') });
      }
    },
    [client],
  );

  useEffect(() => {
    if (!slug) return;
    setPending({});
    setOutcomes({});
    setNotice(null);
    void reload(slug);
    const handle = openStream({
      slug,
      onEvent: (event) => {
        if (!INBOX_EVENTS.has(event.type)) return;
        if (timer.current) clearTimeout(timer.current);
        timer.current = setTimeout(() => void reload(slug, true), RELOAD_MS);
      },
    });
    return () => {
      handle.close();
      if (timer.current) clearTimeout(timer.current);
    };
  }, [slug, reload, openStream]);

  if (!slug) {
    return (
      <EmptyState title="Inbox">
        <p>Choose a receptionist to see its inbox.</p>
        <DeskBacklog />
      </EmptyState>
    );
  }

  const run = async (row: InboxThreadRow, thread: string, what: InboxAct) => {
    const key = keyOf(row, thread);
    setBusy(key);
    setNotice(null);
    const done = (text: string) => setOutcomes((all) => ({ ...all, [key]: { tone: 'ok', text } }));
    const asked = (result: CallResult<unknown>) => {
      if (result.kind === 'pending_approval') setPending((all) => ({ ...all, [key]: result.approval.id }));
      return result.kind === 'done';
    };
    try {
      setOutcomes((all) => {
        const { [key]: _gone, ...rest } = all;
        return rest;
      });
      switch (what.kind) {
        case 'send': {
          if (!row.reply) return;
          const res = await client.call('replies.approve', {
            slug,
            id: row.reply.id,
            ...(what.text === undefined ? {} : { text: what.text }),
          });
          if (asked(res))
            setNotice(
              res.kind === 'done' && res.data.reply.state === 'held'
                ? (res.data.reply.stop_reason ?? 'Not sent yet.')
                : 'Reply sent. The thread is under Sent.',
            );
          break;
        }
        case 'edit': {
          if (!row.reply) return;
          if (asked(await client.call('replies.edit', { slug, id: row.reply.id, text: what.text })))
            done('Draft saved.');
          break;
        }
        case 'take_over':
        case 'hand_back': {
          const owner = what.kind === 'take_over' ? 'operator' : 'cardea';
          asked(await client.call('threads.owner.set', { slug, thread, owner, connection: row.connection }));
          break;
        }
        case 'quarantine': {
          const res = await client.call(
            'quarantine.add',
            { slug, thread, connection: row.connection },
            { confirm: what.confirm },
          );
          if (asked(res)) setNotice('Quarantined. The thread is under Quarantine.');
          break;
        }
        case 'release': {
          if (!row.quarantine) return;
          asked(await client.call('quarantine.release', { slug, id: row.quarantine.id }));
          break;
        }
      }
      await reload(slug, true);
    } catch (error) {
      setOutcomes((all) => ({ ...all, [key]: { tone: 'bad', text: refusal(error) } }));
    } finally {
      setBusy(null);
    }
  };

  return (
    <section aria-label="Inbox" className="inbox">
      <header className="screen-head">
        <h1>Mail threads</h1>
        <p className="muted">
          Every inbound thread with the route triage picked and why. Sender text and drafts are shown as text, never
          followed.
        </p>
      </header>
      <HeldBookings key={`held-${slug}`} slug={slug} />
      <DeskReport key={slug} slug={slug} />
      {notice ? <StatusLine tone="ok">{notice}</StatusLine> : null}
      {loaded.kind === 'loading' ? <StatusLine tone="info">Loading the inbox...</StatusLine> : null}
      {loaded.kind === 'failed' ? <StatusLine tone="bad">{loaded.message}</StatusLine> : null}
      {loaded.kind === 'ready' && loaded.threads.length === 0 ? (
        <EmptyState title="No inbound threads">
          <p>Threads show here once a linked inbox receives mail and triage has read it.</p>
        </EmptyState>
      ) : null}
      {loaded.kind === 'ready' && loaded.threads.length > 0
        ? LANES.map((lane) => {
            const rows = loaded.threads
              .map((row, index) => ({ row, index }))
              .filter(({ row }) => (lane.lanes as readonly string[]).includes(row.lane));
            const heading = `inbox-${lane.id}`;
            return (
              <section key={lane.id} aria-labelledby={heading} className="inbox-section">
                <h2 id={heading}>
                  {lane.title} <span className="small muted">({rows.length})</span>
                </h2>
                {'hint' in lane ? <p className="small muted">{lane.hint}</p> : null}
                {rows.length === 0 ? (
                  <p className="small muted">{lane.empty}</p>
                ) : (
                  <ul className="inbox-cards" aria-label={lane.title}>
                    {rows.map(({ row, index }) => {
                      const thread = untrustedAt(loaded.untrusted, `threads[${index}].thread`)?.text ?? '';
                      const key = keyOf(row, thread);
                      return (
                        <InboxCard
                          key={key}
                          row={row}
                          index={index}
                          untrusted={loaded.untrusted}
                          busy={busy === key}
                          pending={pending[key] ?? null}
                          onDecided={() => {
                            setPending(({ [key]: _gone, ...rest }) => rest);
                            void reload(slug, true);
                          }}
                          outcome={outcomes[key] ?? null}
                          act={(what) => run(row, thread, what)}
                          value={ratings?.threads.get(threadKey(row.connection, thread)) ?? null}
                          valueUntrusted={ratings?.untrusted ?? {}}
                          valueSlug={slug}
                        />
                      );
                    })}
                  </ul>
                )}
              </section>
            );
          })
        : null}
      <DeskBacklog />
    </section>
  );
}
