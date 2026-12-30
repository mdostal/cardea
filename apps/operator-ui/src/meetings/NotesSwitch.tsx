// "Take notes in my meetings" (PANT-4248), at the top of "On your calendars": off, or on for the calendars the
// operator picks, with how many meetings a day it may join. Turning it on, one more calendar and a higher number wait
// for a person's yes on this page; less of it does not. Calendar names are outside text and are only drawn as text.
import { type FormEvent, useEffect, useId, useRef, useState } from 'react';
import type { PendingApproval } from '../api/client';
import { type OperationOutput, type Untrusted, untrustedAt } from '../api/operations';
import { ApproveHere } from '../app/ApproveHere';
import { useServices } from '../app/services';
import { Button } from '../components/Button';
import { StatusLine } from '../components/StatusLine';
import { UntrustedCard, UntrustedText } from '../components/UntrustedText';
import { CalendarsTrouble, declined, type Said } from './calendars-trouble';
import { refusal } from './text';
import { useAsk } from './useAsk';

/** Everybody with a full day has more meetings than the usual number, so more is proposed when it is turned on. */
const PER_DAY = { proposed: 20, max: 50 };

type Calendars = OperationOutput<'meetings.yours.calendars'>;

const howMany = (n: number) => (n === 1 ? 'one calendar' : `${n} calendars`);

export function NotesSwitch({
  slug,
  who,
  on,
  onDone,
}: {
  slug: string;
  /** The assistant's name, or "your assistant". */
  who: string;
  /** For how many calendars it is on. */
  on: number;
  onDone(said: Said): void;
}) {
  const { client } = useServices();
  const { ask, sheet } = useAsk();
  const [open, setOpen] = useState(false);
  const [read, setRead] = useState<{ data: Calendars; untrusted: Untrusted } | null>(null);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [perDay, setPerDay] = useState('');
  const [working, setWorking] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [approval, setApproval] = useState<PendingApproval | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const id = useId();

  useEffect(() => {
    if (!open) return;
    let live = true;
    heading.current?.focus();
    client.call('meetings.yours.calendars', { slug }).then(
      (result) => {
        if (!live || result.kind !== 'done') return;
        const { calendars, joins_per_day: now } = result.data;
        setRead({ data: result.data, untrusted: result.untrusted });
        const noted = calendars.filter((one) => one.notes).map((one) => one.id);
        const offered = calendars.filter((one) => one.can_note).map((one) => one.id);
        // With only one to choose there is nothing to choose.
        setPicked(new Set(noted.length === 0 && offered.length === 1 ? offered : noted));
        setPerDay(String(noted.length === 0 ? Math.max(now, PER_DAY.proposed) : now));
      },
      (error) => live && setProblem(refusal(error, 'Your calendars could not be listed. Try again.')),
    );
    return () => {
      live = false;
    };
  }, [client, slug, open]);

  const close = (said: Said) => {
    setOpen(false);
    setRead(null);
    setApproval(null);
    setProblem(null);
    onDone(said);
  };
  /** The calendar is read again at once, so that the list below says who goes. */
  const saved = async (said: string) => {
    await client.call('meetings.sync', { slug }).catch(() => undefined);
    close({ tone: 'ok', text: said });
  };

  const save = async (calendars: string[], per_day: number | undefined, title: string, action: string) => {
    if (working) return;
    setWorking(true);
    setProblem(null);
    const said =
      calendars.length === 0
        ? 'Notes are no longer taken in your meetings by themselves.'
        : 'Saved. Notes are taken in your meetings.';
    try {
      const result = await client.call(
        'meetings.yours.notes',
        { slug, calendars, ...(per_day === undefined ? {} : { per_day }) },
        {
          confirm: ask({
            title,
            detail:
              calendars.length === 0
                ? 'It stays in a meeting it is in now. The coming ones are left out.'
                : 'It goes into every Google Meet meeting you organised or accepted, and says that it takes notes. Only you get the notes.',
            action,
          }),
        },
      );
      if (result.kind === 'pending_approval') setApproval(result.approval);
      else await saved(said);
    } catch (error) {
      if (declined(error)) return;
      if (open) setProblem(refusal(error));
      else close({ tone: 'warn', text: refusal(error) });
    } finally {
      setWorking(false);
    }
  };

  const calendars = read?.data.calendars ?? [];
  const offered = calendars.map((calendar, i) => ({ calendar, i })).filter(({ calendar }) => calendar.can_note);
  const others = calendars.length - offered.length;
  const number = Number(perDay);
  const numberOk = Number.isInteger(number) && number >= 1 && number <= PER_DAY.max;
  const before = calendars.filter((one) => one.notes).map((one) => one.id);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (picked.size === 0) {
      setProblem('Choose at least one calendar.');
      return;
    }
    if (!numberOk) {
      setProblem(`The number of meetings a day is a whole number from 1 to ${PER_DAY.max}.`);
      return;
    }
    const per_day = number === read?.data.joins_per_day ? undefined : number;
    void save([...picked], per_day, 'Take notes in your meetings?', 'Take notes');
  };

  return (
    <div className="notes-switch" data-notes={on > 0 ? 'on' : 'off'}>
      <h3 ref={heading} tabIndex={-1} id={`${id}-title`}>
        Take notes in my meetings
      </h3>
      <p>
        {on > 0
          ? `On for ${howMany(on)}. ${upper(who)} joins the Google Meet meetings you organised or accepted, says that it takes notes, and gives the notes only to you.`
          : `Off. Turn it on and ${who} joins every Google Meet meeting you organised or accepted, only to take notes for you.`}
      </p>
      <p className="small muted">
        A meeting you have not answered, declined or marked private is never joined, so nobody can send {who} anywhere
        by putting something on your calendar. Zoom, Teams and other meetings with a phone number are joined by phone
        when you allow that too: Settings, under Meetings, has the command (meetings.dial_in.notes).
      </p>
      {approval ? (
        <div className="pending-approval" data-approval={approval.id}>
          <StatusLine tone="warn">
            {upper(who)} would join more meetings than before, so this waits for your yes.
          </StatusLine>
          <ApproveHere
            id={approval.id}
            onApproved={() => void saved('Saved. Notes are taken in your meetings.')}
            onRefused={() => close({ tone: 'info', text: 'Nothing changed.' })}
          />
        </div>
      ) : open ? (
        <form onSubmit={submit} aria-labelledby={`${id}-title`}>
          {read === null && problem === null ? <p className="muted">Asking Google for your calendars…</p> : null}
          {read?.data.problem ? <CalendarsTrouble problem={read.data.problem} /> : null}
          {offered.length > 0 ? (
            <UntrustedCard mark="Names from your Google account">
              <fieldset className="notes-calendars">
                <legend>For the meetings on</legend>
                {offered.map(({ calendar, i }) => (
                  <label key={calendar.id} className="start-choice">
                    <input
                      type="checkbox"
                      checked={picked.has(calendar.id)}
                      onChange={() => {
                        const next = new Set(picked);
                        if (!next.delete(calendar.id)) next.add(calendar.id);
                        setPicked(next);
                      }}
                    />
                    <UntrustedText
                      text={untrustedAt(read?.untrusted ?? {}, `calendars[${i}].name`)?.text ?? calendar.id}
                      source="operator"
                      label="Calendar"
                      said=""
                      bare
                    />
                  </label>
                ))}
              </fieldset>
            </UntrustedCard>
          ) : read && !read.data.problem ? (
            <StatusLine tone="warn">
              None of these calendars is your own, and only on your own does Google say which meetings you accepted.
            </StatusLine>
          ) : null}
          {offered.length > 0 && others > 0 ? (
            <p className="small muted">
              {others === 1 ? 'One more calendar is' : `${others} more calendars are`} not offered, because Cardea
              cannot see there which meetings you accepted.
            </p>
          ) : null}
          {offered.length > 0 ? (
            <>
              <label className="lbl" htmlFor={`${id}-day`}>
                The most meetings {who} joins a day
              </label>
              <input
                id={`${id}-day`}
                className="field notes-per-day"
                type="number"
                inputMode="numeric"
                min={1}
                max={PER_DAY.max}
                value={perDay}
                onChange={(event) => setPerDay(event.target.value)}
              />
            </>
          ) : null}
          {problem ? <StatusLine tone="bad">{problem}</StatusLine> : null}
          <div className="meeting-actions">
            {offered.length > 0 ? (
              <Button type="submit" aria-disabled={working}>
                {working ? 'Saving…' : before.length === 0 ? 'Turn on' : 'Save'}
              </Button>
            ) : null}
            <Button variant="secondary" onClick={() => close(null)}>
              Close
            </Button>
          </div>
        </form>
      ) : (
        <div className="meeting-actions">
          <Button variant={on > 0 ? 'secondary' : 'primary'} onClick={() => setOpen(true)}>
            {on > 0 ? 'Change' : 'Take notes in my meetings'}
          </Button>
          {on > 0 ? (
            <Button
              variant="secondary"
              aria-disabled={working}
              onClick={() => void save([], undefined, 'Stop taking notes in your meetings?', 'Turn off')}
            >
              Turn off
            </Button>
          ) : null}
        </div>
      )}
      {sheet}
    </div>
  );
}

const upper = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);
