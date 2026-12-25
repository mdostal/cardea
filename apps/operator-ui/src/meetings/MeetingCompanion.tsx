// The internal assistant sitting in (s18-sit-in), on a meeting still to come or under way: whether it stays in
// the meeting with you once you are in it, announced and listening only. Switching it on asks for the server's
// confirmation; the series box sets the rule for every meeting of the series instead of this one alone.
import { useCallback, useEffect, useId, useState } from 'react';
import { OperationError } from '../api/client';
import type { CompanionSource, CompanionSwitch } from '../api/operations';
import { useServices } from '../app/services';
import { StatusLine } from '../components/StatusLine';
import { refusal } from './text';
import { useAsk } from './useAsk';

const FROM: Record<CompanionSource, string> = {
  meeting: 'for this meeting',
  series: 'for every meeting of its series',
  setting: 'as the receptionist is set',
  default: 'off unless you switch it on',
};

/** What the card says, from the effective switch. */
export function companionText(companion: CompanionSwitch, source: CompanionSource): string {
  const does =
    companion === 'on'
      ? 'Your assistant stays in with you, announced and listening only'
      : 'Your assistant leaves when you are in it';
  return `${does} (${FROM[source]}).`;
}

export function MeetingCompanion({ slug, id }: { slug: string; id: string }) {
  const { client } = useServices();
  const [view, setView] = useState<{ companion: CompanionSwitch; source: CompanionSource } | null>(null);
  const [series, setSeries] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const field = useId();
  const seriesField = useId();
  const { ask, sheet } = useAsk();

  const load = useCallback(async () => {
    try {
      const result = await client.call('meetings.companion.status', { slug, id });
      if (result.kind === 'done') setView({ companion: result.data.companion, source: result.data.source });
    } catch {
      // Without its status the card says nothing about the assistant; the rest of the card still works.
      setView(null);
    }
  }, [client, slug, id]);

  useEffect(() => {
    void load();
  }, [load]);

  const pick = async (companion: CompanionSwitch) => {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    try {
      const confirm = ask({
        title: 'Have your assistant stay in with you?',
        detail:
          'Once you are in the meeting it stays, says once that it is an AI assistant listening, and says nothing else.',
        action: 'Keep it in',
      });
      const input = { slug, id, companion, ...(series ? { series } : {}) };
      const result = await client.call('meetings.companion', input, { confirm });
      if (result.kind === 'done') setView({ companion: result.data.companion, source: result.data.source });
    } catch (error) {
      // Not confirmed: nothing changed, and the card still shows the switch as it was.
      if (!(error instanceof OperationError && error.code === 'confirm_declined')) setProblem(refusal(error));
    }
    setBusy(false);
  };

  if (view === null) return null;
  return (
    <div className="meeting-cover small" data-companion={view.companion}>
      <p>{companionText(view.companion, view.source)}</p>
      <label htmlFor={field}>Your assistant in this meeting </label>
      <select
        id={field}
        className="field"
        value={view.companion}
        aria-disabled={busy}
        onChange={(event) => void pick(event.target.value as CompanionSwitch)}
      >
        <option value="off">Leaves when you are in it</option>
        <option value="on">Sits in, listening only</option>
      </select>{' '}
      <input
        id={seriesField}
        type="checkbox"
        checked={series}
        disabled={busy}
        onChange={(event) => setSeries(event.target.checked)}
      />
      <label htmlFor={seriesField}> For every meeting of the series</label>
      {problem ? <StatusLine tone="warn">{problem}</StatusLine> : null}
      {sheet}
    </div>
  );
}
