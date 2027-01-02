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
import { Button } from '../components/Button';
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

type Change = { stance: Stance | 'unset' } | { answer: boolean } | { quiet: 'rest' | 'off' };

/** How often the live view looks again: it may have been told to be quiet in the room. */
const FOLLOW_MS = 5_000;

/** What waits for a yes, in the words of what was asked. */
const waits = (next: Exclude<Change, { quiet: unknown }>): string => {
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
  operator: ', because you are expected',
  receptionist: ', as in all its meetings',
};

/** Why it does that there, where it is not this place's own choice. */
const why = (view: StanceView): string =>
  view.stance_from === 'operator' && view.operator === 'seen' ? ', because you are there' : WHOSE[view.stance_from];

/** What it does there, in one line. */
export function stanceText(view: StanceView): string {
  const says =
    view.stance === 'notes'
      ? view.answer_to_name
        ? ' It speaks only when somebody calls it by name.'
        : ' After its first line it says nothing at all.'
      : '';
  // The operator is there and speaks for themselves (PANT-4528).
  if (view.stance === 'meeting' && view.stance_from === 'operator')
    return 'It answers when somebody calls it by name, and seldom adds something by itself.';
  return `${DOES[view.stance]}${says}`;
}

/** For how long it is quiet, and who still gets an answer. */
function quietText({ kind, until }: NonNullable<StanceView['quiet']>): string {
  const at = kind === 'now' && until !== undefined ? new Date(until) : undefined;
  const time = at?.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return `It is quiet ${time === undefined ? 'for the rest of the meeting' : `until ${time}`}. It still takes notes, and answers only you, by its name.`;
}

/** A voice in the room let it speak again: who, as far as that is known, and when. */
function liftedText({ at, sign }: NonNullable<StanceView['quiet_lifted']>): string {
  const time = new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return `Told to speak again in the meeting at ${time}, ${sign === 'confirmed' ? 'by you' : 'by a person shown with your name'}.`;
}

export interface MeetingStanceProps {
  slug: string;
  of: StanceOf;
  label: string;
  /** The meeting runs, and is watched: what changes there is shown within seconds. */
  follow?: boolean;
  /** Whether it says here that it does not see the operator there, with "I am here" beside it. */
  asksHere?: boolean;
}

export function MeetingStance({ slug, of, label, follow = false, asksHere = follow }: MeetingStanceProps) {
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

  useEffect(() => {
    if (!follow) return;
    const timer = setInterval(() => void load(), FOLLOW_MS);
    return () => clearInterval(timer);
  }, [follow, load]);

  const here = async () => {
    if (busy || id === undefined) return;
    setBusy(true);
    setProblem(null);
    try {
      await client.call('meetings.here', { slug, id });
      await load();
    } catch (error) {
      setProblem(refusal(error));
    } finally {
      setBusy(false);
    }
  };

  const change = async (next: Change) => {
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
        of === null && !('quiet' in next)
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
                ...('quiet' in next
                  ? next
                  : 'answer' in next
                    ? { answer_to_name: next.answer ? 'on' : 'off' }
                    : { stance: next.stance }),
              },
              { confirm },
            );
      if (result.kind === 'pending_approval' && !('quiet' in next))
        setApproval({ asked: result.approval, waits: waits(next) });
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
        {own ? null : `${NAMES[view.stance]}${why(view)}. `}
        {stanceText(view)}
      </p>
      {asksHere && view.operator !== 'seen' ? (
        <div className="meeting-actions" data-operator={view.operator ?? 'unknown'}>
          <p className="muted">
            {view.operator === 'expected'
              ? 'I do not see you there yet.'
              : view.operator === 'away'
                ? 'You said that you are not there.'
                : 'I do not know whether you are there.'}
          </p>
          <Button variant="secondary" aria-disabled={busy} onClick={() => void here()}>
            I am here
          </Button>
        </div>
      ) : null}
      {follow || view.quiet ? (
        <div className="meeting-actions" data-quiet={view.quiet?.kind ?? 'off'}>
          {view.quiet ? (
            <StatusLine tone="warn" still>
              {quietText(view.quiet)}
            </StatusLine>
          ) : view.quiet_lifted ? (
            <StatusLine tone="info" still>
              {liftedText(view.quiet_lifted)}
            </StatusLine>
          ) : null}
          <Button
            variant="secondary"
            aria-disabled={busy || view.quiet?.kind === 'rest'}
            onClick={() => void (view.quiet?.kind === 'rest' ? undefined : change({ quiet: 'rest' }))}
          >
            Quiet
          </Button>
          <Button
            variant="secondary"
            aria-disabled={busy || !view.quiet}
            onClick={() => void (view.quiet ? change({ quiet: 'off' }) : undefined)}
          >
            Speak again
          </Button>
        </div>
      ) : null}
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
