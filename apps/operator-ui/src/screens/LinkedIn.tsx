import { useState } from 'react';
import { type Untrusted, untrustedAt } from '../api/operations';
import { useSelection, useServices } from '../app/services';
import { Button } from '../components/Button';
import { EmptyState } from '../components/EmptyState';
import { StatusLine } from '../components/StatusLine';
import { when } from '../records/text';

export function replyText(data: Untrusted, path = 'reply') {
  return untrustedAt(data, `${path}.edited_text`) ?? untrustedAt(data, `${path}.draft_text`);
}

export function ManualSend({
  slug,
  id,
  text,
  disabled,
  onSent,
}: {
  slug: string;
  id: string;
  text: string;
  disabled: boolean;
  onSent: (time: string) => void;
}) {
  const { client } = useServices();
  const [notice, setNotice] = useState('');
  const [saving, setSaving] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setNotice('Copied. Send it in the original app, then mark it sent here.');
    } catch {
      setNotice('Clipboard unavailable. Select the reply and copy it manually.');
    }
  }
  async function mark() {
    setSaving(true);
    try {
      const res = await client.call('linkedin.mark_sent', { slug, id });
      if (res.kind === 'done' && res.data.reply.sent_at) onSent(res.data.reply.sent_at);
    } catch {
      setNotice('Could not mark this reply sent. Check Waiting replies before retrying.');
    } finally {
      setSaving(false);
    }
  }
  return (
    <>
      <div className="actions">
        <Button onClick={copy} disabled={disabled || saving}>
          Copy reply
        </Button>
        <Button variant="secondary" onClick={mark} disabled={disabled || saving}>
          Mark sent
        </Button>
      </div>
      <p role="status">{notice}</p>
    </>
  );
}

export function LinkedIn() {
  const { slug } = useSelection();
  return slug ? (
    <PasteForm key={slug} slug={slug} />
  ) : (
    <EmptyState title="LinkedIn">Choose a receptionist first.</EmptyState>
  );
}

function PasteForm({ slug }: { slug: string }) {
  const { client } = useServices();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [draft, setDraft] = useState<{ id: string; text: string; name: string; sent?: string }>();
  return (
    <section className="stack" aria-label="LinkedIn">
      <header className="screen-head">
        <h1>LinkedIn</h1>
        <p className="muted">
          Paste a message to draft a reply. You send it yourself on LinkedIn. Saved drafts stay in Waiting replies.
        </p>
      </header>
      <form
        className="stack"
        onSubmit={async (event) => {
          event.preventDefault();
          const form = event.currentTarget;
          const fields = new FormData(form);
          setBusy(true);
          setError('');
          setDraft(undefined);
          try {
            const res = await client.call('linkedin.paste', {
              slug,
              name: String(fields.get('sender')),
              profile: String(fields.get('profile')),
              text: String(fields.get('message')),
            });
            if (res.kind !== 'done') return;
            const reply = replyText(res.untrusted);
            if (!reply || reply.truncated) {
              setError('Draft saved. It is too long to show here in full; it waits in Waiting replies.');
              return;
            }
            setDraft({ id: res.data.reply.id, text: reply.text, name: untrustedAt(res.untrusted, 'name')?.text ?? '' });
            form.reset();
          } catch {
            setError('Could not draft a reply. Check the profile address and receptionist setup.');
          } finally {
            setBusy(false);
          }
        }}
      >
        <label>
          Sender name
          <input className="field" name="sender" required maxLength={128} disabled={busy} />
        </label>
        <label>
          Profile address
          <input
            className="field"
            name="profile"
            required
            maxLength={2048}
            placeholder="linkedin.com/in/example-person"
            disabled={busy}
          />
        </label>
        <label>
          Message
          <textarea className="field" name="message" required maxLength={4000} rows={5} disabled={busy} />
        </label>
        <Button type="submit" disabled={busy}>
          {busy ? 'Drafting…' : 'Draft reply'}
        </Button>
      </form>
      {error && <StatusLine tone="bad">{error}</StatusLine>}
      {draft && (
        <section className="stack">
          <h2>Reply to {draft.name}</h2>
          <textarea className="field" aria-label="Draft reply" readOnly rows={5} value={draft.text} />
          {draft.sent ? (
            <StatusLine tone="ok">Marked sent {when(draft.sent)}</StatusLine>
          ) : (
            <ManualSend
              slug={slug}
              id={draft.id}
              text={draft.text}
              disabled={false}
              onSent={(sent) => setDraft((current) => (current?.id === draft.id ? { ...current, sent } : current))}
            />
          )}
        </section>
      )}
    </section>
  );
}
