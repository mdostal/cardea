// The messages inbox: the messages the receptionist took, unread first, newest first within each.
// Every caller-derived field (name, callback number, reason, note) and the summary Cardea wrote from
// the call arrive only in the envelope's `untrusted` part and are drawn only through `UntrustedText`,
// each in its own labelled block. "Mark read" calls `messages.mark_read`; the navigation badge
// follows the unread count. Reading messages needs `read_sensitive`; without it the screen says so.
// `/messages/:id` marks that message and scrolls to it: a message push lands here (s12-push).
// PANT-3644: each message is a row that "j" and "k" step through; Enter opens its conversation (or the message
// itself), "x" ticks it and "r" marks it read while it has the focus. Several ticked ones are marked read with one
// button, and how many were is said once, in one status line, when it is done.
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'wouter';
import { OperationError } from '../api/client';
import { type MessageRecord, type Untrusted, untrustedAt } from '../api/operations';
import { ROW_KEYS, RowKeys, rowProps, useRowKey } from '../app/rows';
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
  ticked,
  onTick,
}: {
  item: Item;
  untrusted: Untrusted;
  onRead: (id: string) => void;
  busy: boolean;
  selected: boolean;
  ticked: boolean;
  onTick: (id: string, on: boolean) => void;
}) {
  const { message, index } = item;
  const timeId = useId();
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
      {...rowProps(
        message.call_id
          ? `/calls/${encodeURIComponent(message.call_id)}`
          : `/messages/${encodeURIComponent(message.id)}`,
      )}
    >
      <RowKeys>
        <p className="message-h">
          {message.read ? null : (
            <Tick id={message.id} ticked={ticked} disabled={busy} onTick={onTick} timeId={timeId} />
          )}
          {message.read ? null : (
            <>
              <span className="dot" aria-hidden="true" />
              <span className="sr-only">Unread</span>
            </>
          )}
          <time id={timeId} dateTime={message.created_at}>
            {when(message.created_at)}
          </time>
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
            <Button variant="secondary" disabled={busy} rowKey={ROW_KEYS.read} onClick={() => onRead(message.id)}>
              Mark read
            </Button>
          )}
          {message.call_id ? (
            <Link href={`/calls/${encodeURIComponent(message.call_id)}`}>Open the conversation</Link>
          ) : null}
        </div>
      </RowKeys>
    </li>
  );
}

/** The tick box of an unread message; "x" ticks it while its row has the focus (on the label, which is pressed). */
function Tick({
  id,
  ticked,
  disabled,
  onTick,
  timeId,
}: {
  id: string;
  ticked: boolean;
  disabled: boolean;
  onTick: (id: string, on: boolean) => void;
  timeId: string;
}) {
  const key = useRowKey(ROW_KEYS.tick);
  return (
    <label className="message-tick" data-row-key={key['data-row-key']}>
      <input
        type="checkbox"
        checked={ticked}
        disabled={disabled}
        aria-keyshortcuts={key['aria-keyshortcuts']}
        aria-describedby={timeId}
        onChange={(event) => onTick(id, event.currentTarget.checked)}
      />
      <span className="sr-only">Tick this message</span>
    </label>
  );
}

/** How many were marked read, said once when a run of them is done. */
export function markedWords(count: number): string {
  return count === 1 ? '1 message marked read.' : `${count} messages marked read.`;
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
  const [ticked, setTicked] = useState<ReadonlySet<string>>(() => new Set());
  const [said, setSaid] = useState<string | null>(null);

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
  /** Only unread messages can be ticked; one that was read meanwhile drops out. */
  const chosen = ordered.filter((item) => !item.message.read && ticked.has(item.message.id));
  const tick = (id: string, on: boolean) =>
    setTicked((current) => {
      const next = new Set(current);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });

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

  /** Marks these, one after the other; it stops at the first that fails, then says once how many were marked. */
  async function markEach(ids: readonly string[]) {
    setMarkingAll(true);
    setSaid(null);
    let marked = 0;
    for (const one of ids) {
      if (!(await markRead(one))) break;
      marked += 1;
    }
    setTicked((current) => new Set([...current].filter((one) => !ids.slice(0, marked).includes(one))));
    setMarkingAll(false);
    if (marked > 0) setSaid(markedWords(marked));
  }

  const markAllRead = () => markEach(ordered.filter((item) => !item.message.read).map((item) => item.message.id));
  const markTickedRead = () => markEach(chosen.map((item) => item.message.id));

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
      <p className="small messages-said" role="status">
        {said}
      </p>
      {count && count > 1 ? (
        <div className="messages-bulk">
          <Button variant="primary" disabled={markingAll || chosen.length === 0} onClick={() => void markTickedRead()}>
            {chosen.length === 0 ? 'Mark ticked read' : `Mark ${chosen.length} ticked read`}
          </Button>
          <Button variant="secondary" disabled={markingAll} onClick={() => void markAllRead()}>
            Mark all read
          </Button>
        </div>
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
              ticked={ticked.has(item.message.id)}
              onTick={tick}
            />
          ))}
        </ul>
      ) : null}
    </section>
  );
}
