// Waiting replies screen (s6-replies-that-wait, D61): lists held text-channel replies waiting for
// the operator, shows the draft and the conversation as plain text (never HTML), and lets the
// operator approve, edit, or drop each held reply.
import { useCallback, useEffect, useState } from 'react';
import {
  type HeldReplyConversationLine,
  type HeldReplyRow,
  type SkippedThread,
  type UnknownSend,
  type Untrusted,
  untrustedAt,
} from '../api/operations';
import { useSelection, useServices } from '../app/services';
import { AtATerminal } from '../components/AtATerminal';
import { Button } from '../components/Button';
import { EmptyState } from '../components/EmptyState';
import { StatusLine } from '../components/StatusLine';
import { UntrustedText } from '../components/UntrustedText';
import { channelName } from '../records/plain';
import { when } from '../records/text';
import { ManualSend, replyText } from './LinkedIn';

type Loaded =
  | { kind: 'loading' }
  | { kind: 'failed'; message: string }
  | { kind: 'ready'; unknown: UnknownSend[]; replies: HeldReplyRow[]; skipped: (SkippedThread & { thread: string })[] };

interface Detail {
  reply: HeldReplyRow;
  conversation: HeldReplyConversationLine[];
  untrusted: Untrusted;
  newer: { channel: string; at: string }[];
  out: { channel: string; at: string; other_receptionist: boolean; by_hand?: boolean }[];
  unread: string[];
  yes: 'sends' | 'writes' | 'in_human_review' | 'by_hand' | null;
  seen: string | null;
}

const isMailbox = (channel: string) => /^channel\.(gmail|imap)(:|$)/.test(channel);
const named = (channel: string) => channelName({ channel_id: channel, path: null });

/** No page shows a reply longer than an answer carries yet (PANT-3649); the terminal shows it whole. */
export const TOO_LONG_HERE = 'This reply is too long to show here in full, and no page shows all of it yet.';
export function WaitingReplies() {
  const { client } = useServices();
  const { slug } = useSelection();
  const [loaded, setLoaded] = useState<Loaded>({ kind: 'loading' });
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [draftEdit, setDraftEdit] = useState('');
  /** Counts up to read the open reply again: they may have written meanwhile. */
  const [reads, setReads] = useState(0);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const reload = useCallback(
    async (currentSlug: string) => {
      setLoaded({ kind: 'loading' });
      try {
        const res = await client.call('replies.list', { slug: currentSlug, state: 'held', limit: 50 });
        if (res.kind !== 'done') {
          setLoaded({ kind: 'failed', message: 'Could not load waiting replies.' });
          return;
        }
        const open = await client.call('outgoing.list', { slug: currentSlug }).catch(() => undefined);
        setLoaded({
          kind: 'ready',
          unknown: open?.kind === 'done' ? open.data.sends : [],
          skipped: (res.data.skipped ?? []).map((row, i) => ({
            ...row,
            thread: untrustedAt(res.untrusted, `skipped[${i}].thread`)?.text ?? '',
          })),
          replies: res.data.replies.map((row, i) => ({
            ...row,
            draft_text: replyText(res.untrusted, `replies[${i}]`)?.text ?? '',
          })),
        });
      } catch {
        setLoaded({ kind: 'failed', message: 'Could not load waiting replies.' });
      }
    },
    [client],
  );

  useEffect(() => {
    if (!slug) return;
    setSelectedId(null);
    setDetail(null);
    setNotice(null);
    void reload(slug);
  }, [slug, reload]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `reads` asks for the same reply once more.
  useEffect(() => {
    if (!slug || !selectedId) {
      setDetail(null);
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const res = await client.call('replies.show', { slug, id: selectedId });
        if (cancelled || res.kind !== 'done') return;
        setDetail({
          reply: res.data.reply,
          conversation: res.data.conversation,
          untrusted: res.untrusted,
          newer: res.data.newer ?? [],
          out: res.data.out ?? [],
          unread: res.data.unread ?? [],
          yes: res.data.yes ?? null,
          seen: res.data.seen ?? null,
        });
        const draft = replyText(res.untrusted);
        // Read again after a refusal: what was typed and why it was refused stay.
        if (reads > 0) return;
        setDraftEdit(draft?.truncated ? '' : (draft?.text ?? ''));
        setNotice(draft?.truncated ? TOO_LONG_HERE : null);
      } catch {
        if (!cancelled) setNotice('Could not load reply details.');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [slug, selectedId, client, reads]);

  if (!slug) {
    return (
      <EmptyState title="Waiting replies">
        <p>Choose a receptionist to view waiting replies.</p>
      </EmptyState>
    );
  }

  const handleSaveEdit = async () => {
    if (!detail || !draftEdit.trim()) return;
    setBusy(true);
    setNotice(null);
    try {
      const res = await client.call('replies.edit', { slug, id: detail.reply.id, text: draftEdit });
      if (res.kind === 'done') {
        setDetail({ ...detail, reply: res.data.reply, untrusted: { ...detail.untrusted, ...res.untrusted } });
        setNotice('Draft updated.');
        // The reasons and the mark were about the words before: both are read again.
        setReads((n) => n + 1);
      }
    } catch {
      setNotice('Could not save edit.');
    } finally {
      setBusy(false);
    }
  };

  const handleApprove = async () => {
    if (!detail) return;
    setBusy(true);
    setNotice(null);
    try {
      const changed = draftEdit.trim() !== (replyText(detail.untrusted)?.text ?? '').trim();
      const res = await client.call('replies.approve', {
        slug,
        id: detail.reply.id,
        ...(changed && draftEdit.trim() ? { text: draftEdit.trim() } : {}),
        // The page showed what they wrote since, so approving it here says it was seen.
        ...(detail.seen === null ? {} : { seen: detail.seen }),
      });
      if (res.kind === 'done') {
        // Written into the mailbox, not sent: it waits on, and says so.
        setNotice(res.data.reply.state === 'held' ? (res.data.reply.stop_reason ?? 'Not sent yet.') : 'Reply sent.');
        setSelectedId(null);
        setDetail(null);
        await reload(slug);
      }
    } catch (error) {
      // Refused: the reason is on the reply, which is read again.
      setNotice(error instanceof Error && error.message !== '' ? error.message : 'Could not send reply.');
      setReads((n) => n + 1);
      await reload(slug);
    } finally {
      setBusy(false);
    }
  };

  const handleSettle = async (id: string, left: 'yes' | 'no') => {
    setBusy(true);
    setNotice(null);
    try {
      const res = await client.call('outgoing.settle', { slug, id, left });
      if (res.kind === 'done') {
        setNotice(left === 'yes' ? 'Noted: it went out.' : 'Noted: it did not go out.');
        await reload(slug);
      }
    } catch {
      setNotice('Could not note that.');
    } finally {
      setBusy(false);
    }
  };

  const handleDrop = async () => {
    if (!detail) return;
    setBusy(true);
    setNotice(null);
    try {
      const res = await client.call('replies.drop', { slug, id: detail.reply.id });
      if (res.kind === 'done') {
        setNotice('Reply dropped.');
        setSelectedId(null);
        setDetail(null);
        await reload(slug);
      }
    } catch {
      setNotice('Could not drop reply.');
    } finally {
      setBusy(false);
    }
  };

  const kept = detail?.reply.kept_here === true;
  const inMailbox = detail !== null && isMailbox(detail.reply.channel_id) && !kept;
  const to = detail && untrustedAt(detail.untrusted, 'mail.to');
  const subject = detail && untrustedAt(detail.untrusted, 'mail.subject');

  return (
    <section aria-label="Waiting replies">
      <header className="screen-head">
        <h1>Waiting replies</h1>
        <p className="muted">Draft replies held for your approval before anything is sent.</p>
      </header>

      {loaded.kind === 'ready' && loaded.skipped.length > 0 && (
        <section aria-label="Skipped threads">
          <h2>Skipped threads</h2>
          <ul className="record-list">
            {loaded.skipped.map((row) => (
              <li key={row.channel + row.thread}>
                <strong>
                  {row.channel === 'channel.imap' ? 'IMAP' : row.channel === 'channel.gmail' ? 'Gmail' : 'LinkedIn'}
                </strong>{' '}
                · {when(row.checked_at)}
                <p>
                  {
                    {
                      marked: 'Another tool marked this person for outreach.',
                      campaign: 'This person is in an outreach campaign.',
                      unknown: 'Cardea could not verify campaign membership.',
                    }[row.reason]
                  }
                </p>
                <UntrustedText source="party" label="Thread" text={row.thread} inline />
              </li>
            ))}
          </ul>
        </section>
      )}
      {loaded.kind === 'ready' && loaded.unknown.length > 0 && (
        <section aria-label="Messages that may not have gone out">
          <h2>Did these go out?</h2>
          <p className="muted">
            The service never answered, so Cardea counts them as sent and does not send them again. Look there, then
            say.
          </p>
          <ul className="record-list">
            {loaded.unknown.map((send) => (
              <li key={send.id}>
                <strong>{channelName({ channel_id: send.channel_id, path: null })}</strong> · {when(send.at)}
                <div className="actions">
                  <Button variant="secondary" onClick={() => void handleSettle(send.id, 'yes')} disabled={busy}>
                    It went out
                  </Button>
                  <Button variant="secondary" onClick={() => void handleSettle(send.id, 'no')} disabled={busy}>
                    It did not
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
      {notice && <StatusLine tone="ok">{notice}</StatusLine>}
      {notice === TOO_LONG_HERE && detail ? (
        <AtATerminal command={`cardea replies show ${slug} ${detail.reply.id}`} />
      ) : null}
      {loaded.kind === 'loading' && <StatusLine tone="warn">Loading waiting replies...</StatusLine>}
      {loaded.kind === 'failed' && <StatusLine tone="bad">{loaded.message}</StatusLine>}
      {loaded.kind === 'ready' && loaded.replies.length === 0 && (
        <EmptyState complete title="No waiting replies">
          All held replies have been handled.
        </EmptyState>
      )}

      {loaded.kind === 'ready' && loaded.replies.length > 0 && (
        <div className="replies-layout">
          <ul className="record-list" aria-label="Held replies list">
            {loaded.replies.map((item) => (
              <li key={item.id} className={selectedId === item.id ? 'record-item selected' : 'record-item'}>
                <button
                  type="button"
                  className="record-link"
                  onClick={() => {
                    setReads(0);
                    setSelectedId(item.id);
                  }}
                >
                  <span className="record-title">{channelName({ channel_id: item.channel_id, path: null })}</span>
                  <span className="record-meta">{when(item.created_at)}</span>
                  <span className="record-preview">{item.edited_text ?? item.draft_text}</span>
                </button>
              </li>
            ))}
          </ul>

          {detail && (
            <section className="reply-detail" aria-label="Selected held reply">
              <h2>Reply on {channelName({ channel_id: detail.reply.channel_id, path: null })}</h2>
              <p className="muted">Expires {when(detail.reply.expires_at)}</p>
              {detail.reply.stop_reason && <StatusLine tone="warn">{detail.reply.stop_reason}</StatusLine>}
              {detail.newer.length > 0 && (
                <StatusLine tone="warn">
                  They wrote again after this was written:{' '}
                  {detail.newer
                    .slice(0, 3)
                    .map(({ channel, at }) => `${channelName({ channel_id: channel, path: null })}, ${when(at)}`)
                    .join('; ')}
                  . Read it before you send this.
                </StatusLine>
              )}
              {detail.out.length > 0 && (
                <section aria-label="Already sent, no answer yet">
                  <StatusLine tone="warn">Already sent to them, with no answer yet:</StatusLine>
                  <ul className="conversation-lines">
                    {detail.out.map((one, i) => {
                      const words = untrustedAt(detail.untrusted, `out[${i}].text`);
                      const by = one.by_hand
                        ? ' (written by hand in your mailbox)'
                        : one.other_receptionist
                          ? ' (another of your assistants)'
                          : '';
                      return (
                        <li key={`${one.channel}-${one.at}`}>
                          {words ? (
                            <UntrustedText
                              label={`${named(one.channel)}, ${when(one.at)}${by}`}
                              source="assistant"
                              text={words.text}
                              truncated={words.truncated}
                            />
                          ) : (
                            <p>
                              {named(one.channel)}, {when(one.at)}
                              {by}
                            </p>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                  <p className="small">Approving this sends it on top of that. Nothing does so by itself.</p>
                </section>
              )}
              {detail.unread.map((line) => (
                <p className="small muted" key={line}>
                  {line}
                </p>
              ))}
              <details className="technical">
                <summary>Technical details</summary>
                <p className="small muted">
                  Channel {detail.reply.channel_id} · reply {detail.reply.id}
                </p>
              </details>

              <h3>Conversation</h3>
              {detail.conversation.length === 0 ? (
                <p className="muted">No conversation lines recorded.</p>
              ) : (
                <ul className="conversation-lines">
                  {detail.conversation.map((line, i) => {
                    const text = untrustedAt(detail.untrusted, `conversation[${i}].text`)?.text ?? line.text ?? '';
                    return (
                      <li key={`${line.at}-${line.speaker}-${text.slice(0, 16)}`}>
                        <UntrustedText label={`${line.speaker}`} source="party" text={text} />
                      </li>
                    );
                  })}
                </ul>
              )}

              <h3>Draft reply</h3>
              {to && <UntrustedText label="To" source="party" text={to.text} inline />}
              {subject && <UntrustedText label="Subject" source="party" text={subject.text} inline />}
              {inMailbox ? (
                /^channel\.imap/.test(detail.reply.channel_id) ? (
                  <p>Review, edit, send or delete this draft in your IMAP mail client.</p>
                ) : (
                  <>
                    <p>Review, edit, send or delete this draft in Gmail. Cardea shows the original draft here.</p>
                    <p style={{ whiteSpace: 'pre-wrap' }}>{replyText(detail.untrusted)?.text}</p>
                    {detail.yes === 'sends' && (
                      <div className="actions">
                        <Button variant="primary" onClick={handleApprove} disabled={busy}>
                          Approve and send as it is in Gmail
                        </Button>
                      </div>
                    )}
                  </>
                )
              ) : (
                <>
                  {detail.yes === 'in_human_review' && <p>This waits for your approval in Human Review.</p>}
                  {detail.yes === 'writes' && (
                    <p>
                      Cardea does not send mail on this connection. Approving writes this into your mailbox as a draft,
                      and you send it there.
                    </p>
                  )}
                  <textarea
                    aria-label="Reply text"
                    rows={5}
                    value={draftEdit}
                    onChange={(e) => setDraftEdit(e.target.value)}
                    disabled={busy}
                  />

                  <div className="actions">
                    {['channel.linkedin-paste', 'channel.dm-bridge'].includes(detail.reply.channel_id) ? (
                      <ManualSend
                        key={detail.reply.id}
                        slug={slug}
                        id={detail.reply.id}
                        text={draftEdit}
                        disabled={busy || !draftEdit || draftEdit !== replyText(detail.untrusted)?.text}
                        onSent={(at) => {
                          setSelectedId(null);
                          setDetail(null);
                          setNotice(`Marked sent ${when(at)}`);
                          void reload(slug);
                        }}
                      />
                    ) : detail.yes === 'in_human_review' || (kept && detail.yes === 'by_hand') ? null : (
                      <Button variant="primary" onClick={handleApprove} disabled={busy || !draftEdit.trim()}>
                        {detail.yes === 'writes' ? 'Approve and put in my mailbox' : 'Approve and send'}
                      </Button>
                    )}
                    <Button variant="secondary" onClick={handleSaveEdit} disabled={busy || !draftEdit.trim()}>
                      Save edit
                    </Button>
                    <Button variant="danger" onClick={handleDrop} disabled={busy}>
                      Drop
                    </Button>
                  </div>
                </>
              )}
            </section>
          )}
        </div>
      )}
    </section>
  );
}
