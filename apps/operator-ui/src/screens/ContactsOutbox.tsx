// The contacts outbox screen (PANT-2881, D81, D41): every person a call, a meeting or the operator offered
// to the contact book waits here until it is sent. Each row can be approved (which only asks: the send is
// carried out when a person approves it at a terminal, D41) or dropped. What the other party said (name,
// numbers, handles, a summary) is outside text: it reaches the screen only through `UntrustedText`, as a
// text node, never as markup or an instruction.
import { useCallback, useEffect, useState } from 'react';
import { Link } from 'wouter';
import {
  type OutboxProposalRow,
  type OutboxResult,
  type OutboxState,
  type Untrusted,
  untrustedAt,
} from '../api/operations';
import { ApproveHere } from '../app/ApproveHere';
import { useSelection, useServices } from '../app/services';
import { Button } from '../components/Button';
import { EmptyState } from '../components/EmptyState';
import { StatusLine } from '../components/StatusLine';
import { UntrustedText } from '../components/UntrustedText';
import { when } from '../records/text';
import { reconfigurePath } from './Settings';

type Loaded =
  | { kind: 'loading' }
  | { kind: 'failed'; message: string }
  | {
      kind: 'ready';
      rows: OutboxProposalRow[];
      untrusted: Untrusted;
      chosen: boolean;
      autoSend: boolean;
      adapter: string;
    };

/** The button that holds new people again instead of sending them on their own (PANT-3649). */
export const HOLD_NEW = 'Hold new people for me';
export const HELD_NOW = 'New people are held for you again.';

const STATE_WORDS: Record<OutboxState, string> = {
  waiting: 'Waiting for you',
  sent: 'Sent',
  dropped: 'Dropped',
  failed: 'Failed, can be tried again',
};

/** The words for a row that a send or a drop answered about, in Cardea's own text. */
const RESULT_WORDS: Record<OutboxResult['result'], string> = {
  sent: 'Sent to the contact book.',
  already_sent: 'Already sent.',
  failed: 'The contact book did not take it. It is kept and can be tried again.',
  refused: 'Not sent.',
  dropped: 'Dropped. Nothing was sent.',
  already_dropped: 'Already dropped.',
  missing: 'That proposal is gone.',
};

const text = (untrusted: Untrusted, path: string): string | undefined => untrustedAt(untrusted, path)?.text;

/** Every text of one row, by field, from the envelope (the data half holds none of it). */
function fieldsOf(untrusted: Untrusted, i: number): { key: string; label: string; value: string; summary?: boolean }[] {
  const at = (field: string) => `proposals[${i}].${field}`;
  const many = (field: string): string[] => {
    const out: string[] = [];
    for (let n = 0; untrustedAt(untrusted, `${at(field)}[${n}]`) !== undefined; n += 1) {
      out.push(text(untrusted, `${at(field)}[${n}]`) ?? '');
    }
    return out;
  };
  const one = (label: string, field: string, summary = false) => {
    const value = text(untrusted, at(field));
    return value === undefined ? [] : [{ label, value, summary }];
  };
  const fields = [
    ...one('Name', 'name'),
    ...many('emails').map((value) => ({ label: 'Email', value })),
    ...many('phones').map((value) => ({ label: 'Phone', value })),
    ...many('handles').map((value) => ({ label: 'Profile', value })),
    ...one('Organisation', 'org'),
    ...one('Title', 'title'),
    ...one('Met', 'where'),
    ...one('Summary', 'summary', true),
  ];
  return fields.map((field, n) => ({ ...field, key: `${field.label}-${n}` }));
}

export function ContactsOutbox() {
  const { client } = useServices();
  const { slug } = useSelection();
  const [loaded, setLoaded] = useState<Loaded>({ kind: 'loading' });
  const [busy, setBusy] = useState<string | null>(null);
  const [notices, setNotices] = useState<Record<string, string>>({});
  const [waiting, setWaiting] = useState<Record<string, string>>({});
  const [notice, setNotice] = useState<string | null>(null);

  const reload = useCallback(
    async (current: string) => {
      try {
        const res = await client.call('contacts.outbox.list', { slug: current, limit: 100 });
        if (res.kind !== 'done') {
          setLoaded({ kind: 'failed', message: 'Could not load the contacts outbox.' });
          return;
        }
        setLoaded({
          kind: 'ready',
          rows: res.data.proposals,
          untrusted: res.untrusted,
          chosen: res.data.chosen,
          autoSend: res.data.auto_send,
          adapter: res.data.adapter,
        });
      } catch {
        setLoaded({ kind: 'failed', message: 'Could not load the contacts outbox.' });
      }
    },
    [client],
  );

  useEffect(() => {
    if (!slug) return;
    setLoaded({ kind: 'loading' });
    setNotices({});
    setWaiting({});
    setNotice(null);
    void reload(slug);
  }, [slug, reload]);

  if (!slug) {
    return (
      <EmptyState title="Contacts outbox">
        <p>Choose a receptionist to see the people waiting to be sent to its contact book.</p>
      </EmptyState>
    );
  }

  const settle = (id: string) =>
    setWaiting((all) => {
      const { [id]: _gone, ...rest } = all;
      return rest;
    });

  const approve = async (id: string) => {
    setBusy(id);
    try {
      const res = await client.call('contacts.outbox.send', { slug, id });
      if (res.kind === 'pending_approval') {
        // Nothing has been sent: the person sees exactly what goes out, then approves it below (D41, D110).
        setWaiting((all) => ({ ...all, [id]: res.approval.id }));
        return;
      }
      const row = res.data.results.find((r) => r.id === id) ?? res.data.results[0];
      setNotices((all) => ({ ...all, [id]: row ? (RESULT_WORDS[row.result] ?? 'Done.') : 'Done.' }));
      await reload(slug);
    } catch {
      setNotices((all) => ({ ...all, [id]: 'Could not ask for the send.' }));
    } finally {
      setBusy(null);
    }
  };

  // Turning the hold back on is the safe way, so it needs no approval (PANT-3649); turning it off stays at a terminal.
  const holdNew = async () => {
    setBusy(HOLD_NEW);
    try {
      const res = await client.call('settings.set', { slug, key: 'contacts_sink.auto_send', value: 'false' });
      if (res.kind === 'done') {
        setNotice(HELD_NOW);
        await reload(slug);
      } else setNotice('Holding new people waits for approval on the Approvals page.');
    } catch {
      setNotice('Could not turn the hold on.');
    } finally {
      setBusy(null);
    }
  };

  const drop = async (id: string) => {
    setBusy(id);
    try {
      const res = await client.call('contacts.outbox.drop', { slug, id });
      if (res.kind === 'done') {
        setNotice('Dropped. Nothing was sent.');
        await reload(slug);
      }
    } catch {
      setNotices((all) => ({ ...all, [id]: 'Could not drop this proposal.' }));
    } finally {
      setBusy(null);
    }
  };

  return (
    <section aria-label="Contacts outbox">
      <header className="screen-head">
        <h1>Contacts outbox</h1>
        <p className="muted">
          People your receptionist met, held for you. Nothing reaches your contact book until you approve it.
        </p>
      </header>
      {notice && <StatusLine tone="ok">{notice}</StatusLine>}
      {loaded.kind === 'loading' && <StatusLine tone="warn">Loading the contacts outbox...</StatusLine>}
      {loaded.kind === 'failed' && <StatusLine tone="bad">{loaded.message}</StatusLine>}
      {loaded.kind === 'ready' && !loaded.chosen && (
        <StatusLine tone="warn">
          No contact book is connected, so nothing can be sent.{' '}
          <Link href={reconfigurePath('contacts_sink')}>Connect one</Link>
        </StatusLine>
      )}
      {loaded.kind === 'ready' && loaded.chosen && loaded.autoSend && (
        <StatusLine tone="warn">
          This receptionist sends new people to {loaded.adapter} on its own, with no hold.{' '}
          <Button variant="secondary" disabled={busy !== null} onClick={() => void holdNew()}>
            {HOLD_NEW}
          </Button>
        </StatusLine>
      )}
      {loaded.kind === 'ready' && loaded.rows.length === 0 && (
        <EmptyState complete title="Nothing waiting">
          <p>No one is waiting to be sent to the contact book.</p>
        </EmptyState>
      )}
      {loaded.kind === 'ready' && loaded.rows.length > 0 && (
        <ul className="record-list" aria-label="Contacts outbox list">
          {loaded.rows.map((row, i) => {
            const open = row.state === 'waiting' || row.state === 'failed';
            return (
              <li key={row.id} className="record-item" data-state={row.state}>
                <p>
                  <strong>{STATE_WORDS[row.state]}</strong> · {row.kind} · {when(row.created_at)}
                </p>
                <dl>
                  {fieldsOf(loaded.untrusted, i).map((field) => (
                    <div key={field.key}>
                      <dt>{field.label}</dt>
                      <dd>
                        <UntrustedText
                          source={field.summary ? 'summary' : 'party'}
                          label={field.summary ? undefined : `${field.label}`}
                          text={field.value}
                        />
                      </dd>
                    </div>
                  ))}
                </dl>
                {row.last_error && <p className="muted">Last try: {row.last_error}</p>}
                {notices[row.id] && <StatusLine tone="ok">{notices[row.id]}</StatusLine>}
                {waiting[row.id] !== undefined && (
                  <ApproveHere
                    id={waiting[row.id] as string}
                    label="send this person"
                    onApproved={() => void reload(slug)}
                    onRefused={() => settle(row.id)}
                  />
                )}
                {open && waiting[row.id] === undefined && (
                  <div className="actions">
                    <Button
                      variant="primary"
                      onClick={() => void approve(row.id)}
                      disabled={busy !== null || !loaded.chosen}
                    >
                      Approve and send
                    </Button>
                    <Button variant="danger" onClick={() => void drop(row.id)} disabled={busy !== null}>
                      Drop
                    </Button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
