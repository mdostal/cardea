// Tidying a conversation (PANT-4926): mark it real, a test or spam, and archive it out of Conversations. A test or spam
// one leaves the default list and is under its own button; an archived one is only under Archived. Nothing is deleted:
// the recording, notes and memory stay, and every mark can be taken back. The page shows what the service kept.
import { useState } from 'react';
import { type CallResult, OperationError } from '../api/client';
import type { CallLabel, LabelState } from '../api/operations';
import { useServices } from '../app/services';
import { Button } from '../components/Button';

const LABELS: readonly { value: CallLabel; label: string }[] = [
  { value: 'real', label: 'Real' },
  { value: 'test', label: 'Test' },
  { value: 'spam', label: 'Spam' },
];

export function TidyPanel(props: { slug: string; id: string; label: CallLabel | null; archivedAt: string | null }) {
  const { slug, id } = props;
  const { client } = useServices();
  const [state, setState] = useState({ label: props.label, archivedAt: props.archivedAt });
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<string | null>(null);

  async function change(run: () => Promise<CallResult<LabelState>>, failed: string) {
    setBusy(true);
    setSaid(null);
    try {
      const response = await run();
      if (response.kind === 'done') {
        setState({ label: response.data.label, archivedAt: response.data.archived_at });
      }
    } catch (err) {
      setSaid(err instanceof OperationError && err.message ? err.message : failed);
    } finally {
      setBusy(false);
    }
  }

  // Pressing the mark it already has clears it.
  const mark = (label: CallLabel) =>
    change(
      () => client.call('calls.label', { slug, id, label: state.label === label ? 'none' : label }),
      'The mark could not be changed.',
    );
  const archive = () =>
    change(
      () => client.call('calls.archive', { slug, id, undo: state.archivedAt !== null }),
      state.archivedAt === null ? 'The conversation could not be archived.' : 'It could not be put back.',
    );

  return (
    <section aria-label="Mark and archive" className="call-tidy">
      <fieldset
        aria-label="Mark as"
        style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center', border: 0, padding: 0 }}
      >
        <span className="small muted">Mark as</span>
        {LABELS.map(({ value, label }) => (
          <Button
            key={value}
            type="button"
            variant={state.label === value ? 'primary' : 'secondary'}
            aria-pressed={state.label === value}
            disabled={busy}
            onClick={() => mark(value)}
          >
            {label}
          </Button>
        ))}
        <Button type="button" variant="secondary" disabled={busy} onClick={archive}>
          {state.archivedAt === null ? 'Archive' : 'Put back in Conversations'}
        </Button>
      </fieldset>
      {state.archivedAt !== null ? (
        <p className="small muted">
          Archived <time dateTime={state.archivedAt}>{new Date(state.archivedAt).toLocaleString()}</time>. It is
          listed only under Archived; nothing was deleted.
        </p>
      ) : null}
      {said ? (
        <p role="alert" className="small">
          {said}
        </p>
      ) : null}
    </section>
  );
}
