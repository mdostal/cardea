// The messages inbox: the messages the receptionist took, unread first, newest first within each.
// Every caller-derived field (name, callback number, reason, note) and the summary Cardea wrote from
// the call arrive only in the envelope's `untrusted` part and are drawn only through `UntrustedText`,
// each in its own labelled block. "Mark read" calls `messages.mark_read`; the navigation badge
// follows the unread count. Reading messages needs `read_sensitive`; without it the screen says so.
// `/messages/:id` marks that message and scrolls to it: a message push lands here (s12-push).
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'wouter';
import { OperationError } from '../api/client';
import { type MessageRecord, type Untrusted, untrustedAt } from '../api/operations';
import { useSelection, useServices } from '../app/services';
import { useUnread } from '../app/unread';
import { Button } from '../components/Button';
import { EmptyState } from '../components/EmptyState';
import { StatusLine } from '../components/StatusLine';
import { UntrustedCard, UntrustedText } from '../components/UntrustedText';
import { MAX_PAGE, WITHHELD, when } from '../records/text';
import { SUMMARY_LABEL } from './CallDetail';

/** The caller fields, in the order they are shown, with the label of each block. */
export const FIELDS = [
  ['caller_name', 'Name'],
  ['callback_number', 'Call back'],
  ['reason', 'Reason'],
  ['note', 'Note'],
] as const;

interface Item {
  message: MessageRecord;
  /** Its place in the `messages.list` answer, which keys its text in `untrusted`. */
  index: number;
}

type Loaded =
  | { kind: 'loading' }
  | { kind: 'withheld' }
  | { kind: 'failed' }
  | { kind: 'messages'; items: Item[]; untrusted: Untrusted };

const newestFirst = (a: Item, b: Item) => Date.parse(b.message.created_at) - Date.parse(a.message.created_at);

/** Unread first, newest first within each group. */
export function inboxOrder(items: readonly Item[]): Item[] {
  return [
    ...items.filter((i) => !i.message.read).sort(newestFirst),
    ...items.filter((i) => i.message.read).sort(newestFirst),
  ];
}

function MessageCard({
  item,
  untrusted,
  onRead,
  busy,
  selected,
}: {
  item: Item;
  untrusted: Untrusted;
  onRead: (id: string) => void;
  busy: boolean;
  selected: boolean;
}) {
  const { message, index } = item;
  const card = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (selected) card.current?.scrollIntoView?.({ block: 'center' });
  }, [selected]);
  const text = (field: string) => untrustedAt(untrusted, `messages[${index}].${field}`);
  const summary = text('summary');
  return (
    <li
      ref={card}
      className={`${message.read ? 'message read' : 'message unread'}${selected ? ' selected' : ''}`}
      data-message={message.id}
      aria-current={selected ? 'true' : undefined}
    >
      <p className="message-h">
        {message.read ? null : (
          <>
            <span className="dot" aria-hidden="true" />
            <span className="sr-only">Unread</span>
          </>
        )}
        <time dateTime={message.created_at}>{when(message.created_at)}</time>
      </p>
      <div className="message-fields">
        <UntrustedCard>
          {FIELDS.map(([field, label]) => {
            const value = text(field);
            return value ? (
              <UntrustedText key={field} text={value.text} source="party" truncated={value.truncated} label={label} />
            ) : null;
          })}
        </UntrustedCard>
      </div>
      {summary ? (
        <UntrustedText text={summary.text} source="summary" truncated={summary.truncated} label={SUMMARY_LABEL} />
      ) : null}
      <div className="actions">
        {message.read ? null : (
          <Button variant="secondary" disabled={busy} onClick={() => onRead(message.id)}>
            Mark read
          </Button>
        )}
        {message.call_id ? (
          <Link href={`/calls/${encodeURIComponent(message.call_id)}`}>Open the conversation</Link>
        ) : null}
      </div>
    </li>
  );
}

export function Messages() {
  const { id } = useParams<{ id?: string }>();
  const { client } = useServices();
  const { slug } = useSelection();
  const unread = useUnread();
  const [loaded, setLoaded] = useState<Loaded>({ kind: 'loading' });
  const [busy, setBusy] = useState<string | null>(null);
  const [failedRead, setFailedRead] = useState(false);
  const [markingAll, setMarkingAll] = useState(false);

  useEffect(() => {
    setLoaded({ kind: 'loading' });
    if (!slug) return;
    let live = true;
    client.call('messages.list', { slug, limit: MAX_PAGE }).then(
      (result) => {
        if (!live || result.kind !== 'done') return;
        const items = result.data.messages.map((message, index) => ({ message, index }));
        setLoaded({ kind: 'messages', items, untrusted: result.untrusted });
      },
      (error: unknown) => {
        if (!live) return;
        setLoaded({ kind: error instanceof OperationError && error.code === 'forbidden' ? 'withheld' : 'failed' });
      },
    );
    return () => {
      live = false;
    };
  }, [client, slug]);

  const items = loaded.kind === 'messages' ? loaded.items : null;
  const count = items ? items.filter((i) => !i.message.read).length : null;
  const { set } = unread;
  useEffect(() => {
    if (count !== null) set(count);
  }, [count, set]);
  const ordered = useMemo(() => (items ? inboxOrder(items) : []), [items]);

  async function markRead(id: string): Promise<boolean> {
    if (!slug) return false;
    setBusy(id);
    setFailedRead(false);
    try {
      const result = await client.call('messages.mark_read', { slug, id });
      if (result.kind !== 'done') return false;
      const readAt = result.data.read_at;
      setLoaded((current) =>
        current.kind === 'messages'
          ? {
              ...current,
              items: current.items.map((i) =>
                i.message.id === id ? { ...i, message: { ...i.message, read: true, read_at: readAt } } : i,
              ),
            }
          : current,
      );
      return true;
    } catch {
      setFailedRead(true);
      return false;
    } finally {
      setBusy(null);
    }
  }

  /** Marks every unread message, one after the other; it stops at the first that fails. */
  async function markAllRead() {
    setMarkingAll(true);
    for (const item of ordered) {
      if (!item.message.read && !(await markRead(item.message.id))) break;
    }
    setMarkingAll(false);
  }

  return (
    <section aria-labelledby="screen-title" className="messages-screen">
      <h1 id="screen-title">
        Messages
        {count ? (
          <>
            {' '}
            <span className="badge info">Unread {count}</span>
          </>
        ) : null}
      </h1>
      {loaded.kind === 'withheld' ? <p className="withheld">{WITHHELD}</p> : null}
      {loaded.kind === 'failed' ? <StatusLine tone="warn">Messages unavailable</StatusLine> : null}
      {failedRead ? <StatusLine tone="warn">That message could not be marked read. Try again.</StatusLine> : null}
      {count && count > 1 ? (
        <Button variant="secondary" disabled={markingAll} onClick={() => void markAllRead()}>
          Mark all read
        </Button>
      ) : null}
      {items && items.length === 0 ? (
        <EmptyState title="No messages">
          <Link href="/talk">Try leaving a message</Link> to see it here.
        </EmptyState>
      ) : null}
      {loaded.kind === 'messages' && ordered.length > 0 ? (
        <ul className="messages" aria-label="Messages">
          {ordered.map((item) => (
            <MessageCard
              key={item.message.id}
              item={item}
              untrusted={loaded.untrusted}
              onRead={markRead}
              busy={markingAll || busy === item.message.id}
              selected={item.message.id === id}
            />
          ))}
        </ul>
      ) : null}
    </section>
  );
}
