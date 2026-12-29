// "Did you want this call?" (PANT-4179, s36-wanted): one press on a finished call, Yes, No or Spam. Pressing another
// changes it; pressing the one that is down takes it back. It marks the caller, not the receptionist (that is the
// review), and changes nothing about later calls.
import { useState } from 'react';
import type { CallWanted, WantedMark } from '../api/operations';
import { useServices } from '../app/services';
import { Button } from '../components/Button';
import { StatusLine } from '../components/StatusLine';

const CHOICES: readonly { mark: WantedMark; label: string }[] = [
  { mark: 'yes', label: 'Yes' },
  { mark: 'no', label: 'No' },
  { mark: 'spam', label: 'Spam' },
];

export function CallWantedPanel({ slug, id, wanted }: { slug: string; id: string; wanted: CallWanted | null }) {
  const { client } = useServices();
  const [kept, setKept] = useState<CallWanted | null>(wanted);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function press(mark: WantedMark) {
    setBusy(true);
    setError(null);
    try {
      const response = await client.call('calls.wanted', { slug, id, mark: kept?.mark === mark ? 'none' : mark });
      if (response.kind === 'done') setKept(response.data.wanted);
      else setError('The answer could not be kept.');
    } catch {
      setError('The answer could not be kept.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-label="Did you want this call?" className="call-wanted">
      <fieldset style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', border: 0, padding: 0 }}>
        <legend>Did you want this call?</legend>
        {CHOICES.map(({ mark, label }) => (
          <Button
            key={mark}
            type="button"
            variant={kept?.mark === mark ? 'primary' : 'secondary'}
            aria-pressed={kept?.mark === mark}
            disabled={busy}
            onClick={() => void press(mark)}
          >
            {label}
          </Button>
        ))}
      </fieldset>
      {kept?.set_by === 'ai_client' ? <p className="muted">Marked by an AI client.</p> : null}
      {error ? <StatusLine tone="warn">{error}</StatusLine> : null}
    </section>
  );
}
