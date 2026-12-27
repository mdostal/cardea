// One inbound thread on the Inbox page (PANT-2943, S13.12): the account it came in on, who answers it,
// the route triage picked and its signals as words, the sender and the message as marked outside text,
// the newest draft, and what the operator can do now. What came from outside (sender, subject, preview,
// thread id) and what the model wrote (the draft) reach the screen only through `UntrustedText` or a
// textarea's value, never as markup. The screen runs every action as an operation.
import { useId, useState } from 'react';
import type { Confirm } from '../api/client';
import { type InboxThreadRow, type Untrusted, untrustedAt } from '../api/operations';
import { ApproveHere } from '../app/ApproveHere';
import { AtATerminal } from '../components/AtATerminal';
import { Button } from '../components/Button';
import { ConfirmButton } from '../components/ConfirmButton';
import { StatusLine } from '../components/StatusLine';
import { UntrustedText } from '../components/UntrustedText';
import { when } from '../records/text';
import { type RatedItem, ValueReasons } from '../value/ValueReasons';
import {
  accountText,
  GMAIL_SEND_COMMAND,
  GMAIL_SEND_LATER,
  OWNER_TEXT,
  ROUTE_TEXT,
  ROUTE_TONE,
  SLOTS_LATER,
  signalText,
} from './text';

/** What can be pressed on a card; the screen does it. */
export type InboxAct =
  | { kind: 'send'; text?: string }
  | { kind: 'edit'; text: string }
  | { kind: 'take_over' }
  | { kind: 'hand_back' }
  | { kind: 'quarantine'; confirm: Confirm }
  | { kind: 'release' };

export interface InboxCardProps {
  row: InboxThreadRow;
  /** Its place in the answer of `inbound.list`, which keys its outside text. */
  index: number;
  untrusted: Untrusted;
  /** An action of this card is under way. */
  busy: boolean;
  /** The approval this card asked for, waiting to be decided on the card. */
  pending: string | null;
  /** That approval was given or turned down here. */
  onDecided(): void;
  /** What became of the last action, in words. */
  outcome: { tone: 'ok' | 'bad'; text: string } | null;
  act(what: InboxAct): Promise<void>;
  /** Its value rating with reasons (s21), when rated; operator only. */
  value?: RatedItem | null;
  /** The outside text of `value.ratings.list`, which keys the rating's. */
  valueUntrusted?: Untrusted;
  /** The receptionist, which turns on the worth-it mark on the rating (s21-value-feedback). */
  valueSlug?: string | null;
}

export function InboxCard({
  row,
  index,
  untrusted,
  busy,
  pending,
  onDecided,
  outcome,
  act,
  value = null,
  valueUntrusted = {},
  valueSlug = null,
}: InboxCardProps) {
  const title = useId();
  const sendNote = useId();
  const at = `threads[${index}]`;
  const text = (field: string) => untrustedAt(untrusted, `${at}.${field}`);
  const sender = text('sender');
  const senderName = text('sender_name');
  const subject = text('subject');
  const preview = text('preview');
  const draft = text('reply.edited_text') ?? text('reply.draft_text');
  const drafted = draft?.text ?? '';
  const [edit, setEdit] = useState(drafted);
  // A new draft fills the box while drawing, never in an effect: an effect also runs once just after
  // the card appears, and wiped an edit made in between.
  const [filledFrom, setFilledFrom] = useState(drafted);
  if (filledFrom !== drafted) {
    setFilledFrom(drafted);
    setEdit(drafted);
  }

  const reply = row.reply;
  const waiting = reply?.state === 'held';
  const fromCardea = reply?.sent_from === 'cardea';
  const quarantined = row.lane === 'quarantined';
  const changed = edit.trim() !== drafted.trim();

  return (
    <li
      className="inbox-card card"
      aria-labelledby={title}
      data-lane={row.lane}
      data-route={row.route}
      data-connection={row.connection}
    >
      <p className="inbox-h" id={title}>
        <strong>{accountText(row)}</strong>
        <time dateTime={row.received_at}>{when(row.received_at)}</time>
        {row.messages > 1 ? <span className="small muted">{row.messages} messages</span> : null}
      </p>
      <StatusLine still tone={ROUTE_TONE[row.route]}>
        {ROUTE_TEXT[row.route]}
        {row.held ? ' (held for you to decide)' : ''}
      </StatusLine>

      <div className="inbox-from">
        {senderName ? <UntrustedText inline label="Sender name" source="party" text={senderName.text} /> : null}
        {sender ? <UntrustedText inline label="Sender address" source="party" text={sender.text} /> : null}
        {subject ? <UntrustedText inline label="Subject" source="party" text={subject.text} /> : null}
        {preview ? (
          <UntrustedText label="Message" source="party" text={preview.text} truncated={preview.truncated} />
        ) : null}
      </div>

      <p className="small">
        {row.verified ? 'Verified sender.' : 'Sender not verified.'} {OWNER_TEXT[row.owner]}
        {row.owner_set_by === 'detected' ? ' (seen in the mailbox).' : '.'}
      </p>

      {row.signals.length === 0 ? (
        <p className="small muted">No signals.</p>
      ) : (
        <ul className="inbox-signals small" aria-label="Signals">
          {row.signals.map((s) => (
            <li key={s.signal}>
              <strong>{signalText(s.signal)}</strong>: {s.note}
              {s.by === 'classifier' ? ' (from the classifier)' : ''}
            </li>
          ))}
        </ul>
      )}
      {row.notes.length > 0 ? (
        <ul className="small" aria-label="Notes">
          {row.notes.map((note) => (
            <li key={note}>{note}</li>
          ))}
        </ul>
      ) : null}
      {value ? <ValueReasons rated={value} untrusted={valueUntrusted} slug={valueSlug} /> : null}
      {row.route === 'escalate_or_book' && !quarantined ? <p className="small muted">{SLOTS_LATER}</p> : null}

      {reply && draft ? (
        <div className="inbox-draft">
          {waiting && fromCardea ? (
            <label>
              <span className="small">Draft reply (written by the receptionist; check it before sending)</span>
              <textarea rows={5} value={edit} onChange={(e) => setEdit(e.target.value)} disabled={busy} />
            </label>
          ) : (
            <UntrustedText
              label={reply.state === 'sent' ? 'Sent reply' : 'Draft reply'}
              source="assistant"
              text={draft.text}
              truncated={draft.truncated}
            />
          )}
          {reply.state === 'sent' && reply.sent_at ? <p className="small">Sent {when(reply.sent_at)}.</p> : null}
          {reply.state === 'dropped' ? <p className="small muted">This draft was dropped.</p> : null}
          {waiting && !fromCardea ? (
            <p className="small" id={sendNote}>
              {reply.sent_from === 'in_imap'
                ? 'Review and send this draft in your IMAP mail client.'
                : reply.sent_from === 'manual'
                  ? 'Copy the draft in Waiting replies, send it in the original app and mark it sent.'
                  : GMAIL_SEND_LATER}
            </p>
          ) : null}
          {waiting && !fromCardea && reply.sent_from !== 'in_imap' && reply.sent_from !== 'manual' ? (
            <AtATerminal command={GMAIL_SEND_COMMAND} />
          ) : null}
        </div>
      ) : null}

      {pending ? <ApproveHere id={pending} onApproved={onDecided} onRefused={onDecided} /> : null}
      {outcome ? (
        <p className={`status ${outcome.tone === 'ok' ? 'ok' : 'bad'} small`}>
          <span>{outcome.text}</span>
        </p>
      ) : null}

      <div className="inbox-actions">
        {waiting && fromCardea ? (
          <>
            <Button
              variant="primary"
              disabled={busy || !edit.trim()}
              onClick={() => void act({ kind: 'send', ...(changed ? { text: edit.trim() } : {}) })}
            >
              Approve and send
            </Button>
            <Button
              variant="secondary"
              disabled={busy || !changed || !edit.trim()}
              onClick={() => void act({ kind: 'edit', text: edit.trim() })}
            >
              Save edit
            </Button>
          </>
        ) : null}
        {waiting && reply?.sent_from === 'in_gmail' ? (
          <Button variant="primary" aria-disabled="true" aria-describedby={sendNote} onClick={() => undefined}>
            Approve and send
          </Button>
        ) : null}
        {!quarantined && row.owner !== 'operator' ? (
          <Button variant="secondary" disabled={busy} onClick={() => void act({ kind: 'take_over' })}>
            Take over
          </Button>
        ) : null}
        {!quarantined && row.owner !== 'cardea' ? (
          <Button variant="secondary" disabled={busy} onClick={() => void act({ kind: 'hand_back' })}>
            Hand back to Cardea
          </Button>
        ) : null}
        {!quarantined ? (
          <ConfirmButton
            label="Quarantine"
            variant="danger"
            disabled={busy}
            run={(confirm) => act({ kind: 'quarantine', confirm })}
          />
        ) : null}
        {quarantined && row.quarantine ? (
          <Button variant="secondary" disabled={busy} onClick={() => void act({ kind: 'release' })}>
            Release
          </Button>
        ) : null}
      </div>
    </li>
  );
}
