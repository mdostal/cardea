// How the assistant is in a meeting (PANT-4301): it listens only, takes part, runs the meeting, or decides. The same
// choice in three places: for one coming or running meeting on its card, for the meetings of one of the operator's
// own calendars, and for the receptionist, which holds where neither chose. Only what makes it quieter goes straight
// through; anything that lets it speak more waits for a person's yes, right here. In every one of them it still says
// once that it takes notes and records.
import { useCallback, useEffect, useId, useState } from 'react';
import type { PendingApproval } from '../api/client';
import type { MeetingStance as Stance, StanceView } from '../api/operations';
import { ApproveHere } from '../app/ApproveHere';
import { useServices } from '../app/services';
import { StatusLine } from '../components/StatusLine';
import { declined } from './calendars-trouble';
import { refusal } from './text';
import { useAsk } from './useAsk';

/** One meeting, the meetings of one calendar, or, with neither, the receptionist's own choice. */
export type StanceOf = { id: string } | { calendar: string } | null;

const NAMES: Record<Stance, string> = {
  notes: 'Listen only',
  meeting: 'Take part',
  host: 'Run the meeting',
  auto: 'Decide for me',
  screen: 'Screen the people there',
};
const CHOICES: readonly Stance[] = ['notes', 'meeting', 'host', 'auto'];

/** What waits for a yes, in the words of what was asked. */
const waits = (next: { stance: Stance | 'unset' } | { answer: boolean }): string => {
  if ('answer' in next) return next.answer ? 'It answers to its name again' : 'It stops answering to its name';
  return next.stance === 'unset' ? 'It goes back to the usual way' : `“${NAMES[next.stance]}” starts`;
};

const DOES: Record<Stance, string> = {
  notes: 'It takes notes in the background.',
  meeting: 'It answers and talks along, like a guest.',
  host: 'It leads the conversation and closes the meeting.',
  auto: 'It runs the meetings it was asked to hold, and takes part in the others.',
  screen: 'It asks who is there and what they want, as on a call.',
};

/** Where the choice comes from, when it is not this place's own. */
const WHOSE: Record<StanceView['stance_from'], string> = {
  meeting: '',
  calendar: ', as you chose for this calendar',
  notes: ', because it goes there to take notes',
  receptionist: ', as in all its meetings',
};

/** What it does there, in one line. */
export function stanceText(view: StanceView): string {
  const says =
    view.stance === 'notes'
      ? view.answer_to_name
        ? ' It speaks only when somebody calls it by name.'
        : ' After its first line it says nothing at all.'
      : '';
  return `${DOES[view.stance]}${says}`;
}

export function MeetingStance({ slug, of, label }: { slug: string; of: StanceOf; label: string }) {
  const { client } = useServices();
  const { ask, sheet } = useAsk();
  const [view, setView] = useState<StanceView | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [approval, setApproval] = useState<{ asked: PendingApproval; waits: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const field = useId();
  const id = of !== null && 'id' in of ? of.id : undefined;
  const calendar = of !== null && 'calendar' in of ? of.calendar : undefined;

  const load = useCallback(async () => {
    try {
      const where = { ...(id === undefined ? {} : { id }), ...(calendar === undefined ? {} : { calendar }) };
      const result = await client.call('meetings.stance.status', { slug, ...where });
      if (result.kind === 'done') setView(result.data.meeting);
    } catch {
      // Not readable: the page says nothing about it, and the rest still works.
      setView(null);
    }
  }, [client, slug, id, calendar]);

  useEffect(() => {
    void load();
  }, [load]);

  const change = async (next: { stance: Stance | 'unset' } | { answer: boolean }) => {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    const confirm = ask({
      title:
        'answer' in next
          ? next.answer
            ? 'Let it answer to its name?'
            : 'Stop it answering to its name?'
          : 'Change how it is in meetings?',
      detail: 'Everyone there is still told that it takes notes and records.',
      action: 'Change it',
    });
    try {
      const result =
        of === null
          ? await client.call(
              'settings.set',
              'answer' in next
                ? { slug, key: 'meetings.answer_to_name', value: String(next.answer) }
                : { slug, key: 'meetings.stance', value: next.stance },
              { confirm },
            )
          : await client.call(
              'meetings.stance',
              {
                slug,
                ...of,
                ...('answer' in next ? { answer_to_name: next.answer ? 'on' : 'off' } : { stance: next.stance }),
              },
              { confirm },
            );
      if (result.kind === 'pending_approval') setApproval({ asked: result.approval, waits: waits(next) });
      else {
        setApproval(null);
        await load();
      }
    } catch (error) {
      if (!declined(error)) setProblem(refusal(error));
    } finally {
      setBusy(false);
    }
  };

  if (view === null) return null;
  const from = id !== undefined ? 'meeting' : calendar !== undefined ? 'calendar' : 'receptionist';
  const own = view.stance_from === from;
  const offered = own && view.stance === 'screen' ? [...CHOICES, view.stance] : CHOICES;
  return (
    <div className="meeting-stance small" data-stance={view.stance}>
      <label htmlFor={field}>{label} </label>
      <select
        id={field}
        className="field"
        value={own ? view.stance : 'unset'}
        aria-disabled={busy}
        aria-describedby={`${field}-does`}
        onChange={(event) => void change({ stance: event.target.value as Stance | 'unset' })}
      >
        {of === null ? null : (
          <option value="unset">{own ? 'As usual' : `As usual: ${NAMES[view.stance].toLowerCase()}`}</option>
        )}
        {offered.map((one) => (
          <option key={one} value={one}>
            {NAMES[one]}
          </option>
        ))}
      </select>
      <p id={`${field}-does`} className="muted">
        {own ? null : `${NAMES[view.stance]}${WHOSE[view.stance_from]}. `}
        {stanceText(view)}
      </p>
      {view.stance === 'notes' ? (
        <label className="start-choice">
          <input
            type="checkbox"
            checked={view.answer_to_name}
            aria-disabled={busy}
            onChange={(event) => void change({ answer: event.target.checked })}
          />
          Answers when spoken to by name
        </label>
      ) : null}
      {approval ? (
        <div className="pending-approval" data-approval={approval.asked.id}>
          <StatusLine tone="warn">{approval.waits} after your yes. Until then nothing changes.</StatusLine>
          <ApproveHere
            id={approval.asked.id}
            onApproved={() => {
              setApproval(null);
              void load();
            }}
            onRefused={() => setApproval(null)}
          />
        </div>
      ) : null}
      {problem ? <StatusLine tone="warn">{problem}</StatusLine> : null}
      {sheet}
    </div>
  );
}
