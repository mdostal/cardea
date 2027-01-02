// "On your calendars" on the Meetings page (PANT-3758): the coming video meetings of the operator's own calendars,
// each with one button that sends the assistant to it. Nobody goes to one unless that is pressed, or "Take notes in my
// meetings" is on for it (./NotesSwitch.tsx). They are read live
// from the calendars and not kept; titles, organisers and calendar names are outside text and are only drawn as text.
import { type FormEvent, useCallback, useEffect, useId, useRef, useState } from 'react';
import type { PendingApproval } from '../api/client';
import {
  type MeetingRow,
  type OperationOutput,
  type Untrusted,
  untrustedAt,
  type YourMeetingRow,
} from '../api/operations';
import { ApproveHere } from '../app/ApproveHere';
import { useServices } from '../app/services';
import { Button } from '../components/Button';
import { StatusLine, type Tone } from '../components/StatusLine';
import { UntrustedCard, UntrustedText } from '../components/UntrustedText';
import { when } from '../records/text';
import { useAssistantName } from '../talk/assistant-name';
import { CalendarsTrouble, declined, type Said } from './calendars-trouble';
import { MeetingStance } from './MeetingStance';
import { NotesSwitch } from './NotesSwitch';
import { platformText, refusal } from './text';
import { useAsk } from './useAsk';

/** Each read asks Google for every chosen calendar, so it is not done as often as the list of meetings. */
export const YOURS_REFRESH_MS = 5 * 60_000;

interface Read<T> {
  data: T;
  untrusted: Untrusted;
}
/** Which calendars are shown here, and which count as busy when the assistant offers times. */
function Picker({ slug, who, onDone }: { slug: string; who: string; onDone(said: Said): void }) {
  const { client } = useServices();
  const { ask, sheet } = useAsk();
  const [read, setRead] = useState<Read<OperationOutput<'meetings.yours.calendars'>> | null>(null);
  const [show, setShow] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const [working, setWorking] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [approval, setApproval] = useState<PendingApproval | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const id = useId();

  useEffect(() => {
    heading.current?.focus();
  }, []);

  useEffect(() => {
    let live = true;
    client.call('meetings.yours.calendars', { slug }).then(
      (result) => {
        if (!live || result.kind !== 'done') return;
        const { calendars } = result.data;
        setRead({ data: result.data, untrusted: result.untrusted });
        setShow(new Set(calendars.filter((one) => one.shown).map((one) => one.id)));
        setBusy(new Set(calendars.filter((one) => one.busy).map((one) => one.id)));
      },
      (error) => live && setProblem(refusal(error, 'Your calendars could not be listed. Try again.')),
    );
    return () => {
      live = false;
    };
  }, [client, slug]);

  const calendars = read?.data.calendars ?? [];
  const busyChanged = calendars.some((one) => one.busy !== busy.has(one.id));
  const flip = (from: ReadonlySet<string>, one: string) => {
    const next = new Set(from);
    if (!next.delete(one)) next.add(one);
    return next;
  };

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (working) return;
    setWorking(true);
    setProblem(null);
    try {
      const result = await client.call(
        'meetings.yours.choose',
        { slug, show: [...show], ...(busyChanged ? { busy: [...busy] } : {}) },
        {
          confirm: ask({
            title: 'Use these calendars?',
            detail:
              'Cardea only reads them. Nobody joins a meeting on them unless you press Send or turn on notes for them.',
            action: 'Use them',
          }),
        },
      );
      if (result.kind === 'pending_approval') setApproval(result.approval);
      else onDone({ tone: 'ok', text: 'Saved.' });
    } catch (error) {
      if (!declined(error)) setProblem(refusal(error));
    } finally {
      setWorking(false);
    }
  };

  return (
    <div className="your-calendars-picker">
      <h3 ref={heading} tabIndex={-1} id={`${id}-title`}>
        Your calendars
      </h3>
      {read === null && problem === null ? <p className="muted">Asking Google for your calendars…</p> : null}
      {read?.data.problem ? <CalendarsTrouble problem={read.data.problem} /> : null}
      {read && !read.data.problem && calendars.length === 0 ? <p>Google lists no calendars for this account.</p> : null}
      {approval ? (
        <div className="pending-approval" data-approval={approval.id}>
          <StatusLine tone="warn">
            {who} would offer more of your time than before, so this waits for your yes. Nothing changed yet.
          </StatusLine>
          <ApproveHere
            id={approval.id}
            onApproved={() => onDone({ tone: 'ok', text: 'Saved.' })}
            onRefused={() => onDone({ tone: 'info', text: 'Nothing changed.' })}
          />
        </div>
      ) : (
        <form onSubmit={save} aria-labelledby={`${id}-title`}>
          {calendars.length > 0 ? (
            <UntrustedCard mark="Names from your Google account">
              <ul className="your-calendars-list">
                {calendars.map((calendar, i) => {
                  const name = untrustedAt(read?.untrusted ?? {}, `calendars[${i}].name`);
                  return (
                    <li key={calendar.id}>
                      <fieldset>
                        <legend>
                          <UntrustedText
                            text={name?.text ?? calendar.id}
                            source="operator"
                            label="Calendar"
                            said=""
                            bare
                          />
                        </legend>
                        <label className="start-choice">
                          <input
                            type="checkbox"
                            checked={show.has(calendar.id)}
                            onChange={() => setShow(flip(show, calendar.id))}
                          />
                          Show its meetings here
                        </label>
                        <label className="start-choice">
                          <input
                            type="checkbox"
                            checked={busy.has(calendar.id)}
                            onChange={() => setBusy(flip(busy, calendar.id))}
                          />
                          Count as busy when {who} offers times
                        </label>
                      </fieldset>
                    </li>
                  );
                })}
              </ul>
            </UntrustedCard>
          ) : null}
          <p className="small muted">
            People who call only ever hear which times are free, never what is on a calendar.
          </p>
          {problem ? <StatusLine tone="bad">{problem}</StatusLine> : null}
          <div className="meeting-actions">
            {calendars.length > 0 ? (
              <Button type="submit" aria-disabled={working}>
                {working ? 'Saving…' : 'Save'}
              </Button>
            ) : null}
            <Button variant="secondary" onClick={() => onDone(null)}>
              Close
            </Button>
          </div>
        </form>
      )}
      {approval === null && calendars.some((one) => one.shown || one.notes) ? (
        <section aria-labelledby={`${id}-stance`}>
          <h4 id={`${id}-stance`}>How {who} is in the meetings of each calendar</h4>
          <UntrustedCard mark="Names from your Google account">
            <ul className="your-calendars-list">
              {calendars.map((calendar, i) =>
                calendar.shown || calendar.notes ? (
                  <li key={calendar.id}>
                    <UntrustedText
                      text={untrustedAt(read?.untrusted ?? {}, `calendars[${i}].name`)?.text ?? calendar.id}
                      source="operator"
                      label="Calendar"
                      said=""
                      bare
                    />
                    <MeetingStance slug={slug} of={{ calendar: calendar.id }} label="In its meetings" />
                  </li>
                ) : null,
              )}
            </ul>
          </UntrustedCard>
        </section>
      ) : null}
      {sheet}
    </div>
  );
}

/** What the row says about a meeting that somebody was sent to, or null while nobody is going. */
function planText(state: MeetingRow['state'] | undefined, who: string): { tone: Tone; text: string } | null {
  switch (state) {
    case 'scheduled':
      return { tone: 'ok', text: `${who} is coming` };
    case 'joining':
      return { tone: 'info', text: `${who} is on the way in` };
    case 'in_meeting':
      return { tone: 'ok', text: `${who} is in the meeting` };
    case 'ended':
      return { tone: 'info', text: `${who} was in it` };
    case 'failed':
      return { tone: 'bad', text: `${who} could not get in` };
    case 'declined':
      return { tone: 'info', text: 'You declined this one' };
    default:
      return null;
  }
}

/** What "Take notes in my meetings" makes of a meeting, or null where it has nothing to do with it. */
function notesText(notes: YourMeetingRow['notes'], who: string): { tone: Tone; text: string } | null {
  switch (notes) {
    case 'goes':
      return { tone: 'ok', text: `${who} takes notes in it` };
    case 'soon':
      return { tone: 'info', text: `${who} takes notes in it, once Cardea has read your calendar again` };
    case 'busy':
      return { tone: 'warn', text: `Nobody takes notes in it: ${who} is in another meeting then` };
    case 'daily_cap':
      return { tone: 'warn', text: `Nobody takes notes in it: ${who} joins no more meetings that day` };
    case 'left_out':
      return { tone: 'info', text: 'No notes, as you chose' };
    case 'other_receptionist':
      return { tone: 'ok', text: 'Another of your receptionists takes notes in it' };
    case 'declined':
      return { tone: 'info', text: 'No notes: you declined it' };
    case 'private':
      return { tone: 'info', text: 'No notes: it is marked private' };
    case 'unanswered':
      return { tone: 'info', text: 'No notes until you accept it' };
    case 'unknown':
      return { tone: 'info', text: 'No notes: your calendar does not say that you accepted it' };
    case 'no_meet_link':
      return { tone: 'info', text: 'No notes: notes are not switched on for the service it is on' };
    default:
      return null;
  }
}
/** Somebody takes notes, or cannot at that time: then there is nobody to send. */
const NO_SEND: readonly YourMeetingRow['notes'][] = ['goes', 'soon', 'busy', 'daily_cap', 'other_receptionist'];

export function YourCalendars({
  slug,
  meetings,
  reads,
  onChanged,
}: {
  slug: string;
  /** The receptionist's own list, which is newer about a meeting that was sent for. */
  meetings: readonly MeetingRow[] | null;
  /** Goes up when the operator asks for the calendar to be read. */
  reads: number;
  /** The planned meetings changed: the list above is read again. */
  onChanged(): Promise<void>;
}) {
  const { client } = useServices();
  const { ask, sheet } = useAsk();
  const name = useAssistantName(slug);
  const who = name ?? 'Your assistant';
  const whom = name ?? 'your assistant';
  const [read, setRead] = useState<Read<OperationOutput<'meetings.yours.list'>> | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [choosing, setChoosing] = useState(false);
  /** The meetings the operator will not be in themselves. */
  const [away, setAway] = useState<ReadonlySet<string>>(new Set());
  const [working, setWorking] = useState(false);
  const [said, setSaid] = useState<Said>(null);
  const latest = useRef(0);
  const running = useRef(false);
  const status = useRef<HTMLDivElement>(null);
  const section = useRef<HTMLElement>(null);
  /** The row whose button was pressed: the button is replaced, so the focus goes to the one in its place. */
  const pressed = useRef<string | null>(null);
  const id = useId();

  const reload = useCallback(async () => {
    const mine = ++latest.current;
    try {
      const result = await client.call('meetings.yours.list', { slug });
      if (mine !== latest.current || result.kind !== 'done') return;
      setRead({ data: result.data, untrusted: result.untrusted });
      setFailed(null);
    } catch (error) {
      if (mine === latest.current) setFailed(refusal(error, 'Your calendars could not be read. Trying again soon.'));
    }
  }, [client, slug]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `reads` asks for another read
  useEffect(() => {
    void reload();
    const timer = setInterval(() => {
      if (document.visibilityState !== 'hidden') void reload();
    }, YOURS_REFRESH_MS);
    return () => {
      latest.current++;
      clearInterval(timer);
    };
  }, [reload, reads]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: it is the new list that takes the button away
  useEffect(() => {
    const row = pressed.current;
    if (row === null || working) return;
    pressed.current = null;
    if (document.activeElement !== document.body) return;
    const button = section.current?.querySelector<HTMLElement>(`[data-yours="${CSS.escape(row)}"] button`);
    (button ?? status.current)?.focus();
  }, [read, working]);

  const run = async (row: YourMeetingRow, work: () => Promise<Said>) => {
    if (running.current) return;
    running.current = true;
    setWorking(true);
    setSaid(null);
    try {
      setSaid(await work());
      pressed.current = row.id;
      await Promise.all([reload(), onChanged()]);
    } catch (error) {
      if (!declined(error)) {
        setSaid({ tone: 'warn', text: refusal(error) });
        void reload();
      }
    } finally {
      running.current = false;
      setWorking(false);
    }
  };

  const thereOf = (row: YourMeetingRow) => (away.has(row.id) ? 'no' : 'yes');

  const send = (row: YourMeetingRow) =>
    run(row, async () => {
      await client.call(
        'meetings.yours.send',
        { slug, id: row.id, operator_there: thereOf(row) },
        {
          confirm: ask({
            title: `Send ${whom} to this meeting?`,
            detail:
              thereOf(row) === 'yes'
                ? 'It goes in at the start, says its opening line and leaves the talking to you. If the meeting moves or is cancelled, it follows.'
                : 'It goes in at the start and says its opening line. If the meeting moves or is cancelled, it follows.',
            action: `Send ${whom}`,
          }),
        },
      );
      return { tone: 'ok', text: `${who} is coming to that meeting.` };
    });

  const instead = (row: YourMeetingRow) =>
    run(row, async () => {
      await client.call(
        'meetings.yours.send',
        { slug, id: row.id, instead: true },
        {
          confirm: ask({
            title: 'Take notes in this meeting?',
            detail:
              row.notes === 'busy'
                ? `${who} takes notes here, and leaves out your other meeting at that time.`
                : `${who} goes in at the start, only to take notes.`,
            action: 'Take notes here',
          }),
        },
      );
      return { tone: 'ok', text: `${who} takes notes in that meeting.` };
    });

  const undo = (row: YourMeetingRow, planned: string) =>
    run(row, async () => {
      await client.call('meetings.yours.unsend', { slug, id: planned });
      return { tone: 'ok', text: `${who} stays out of that meeting. Nobody was told.` };
    });

  const data = read?.data;
  const unread = data && !data.problem ? data.unread : 0;
  return (
    <section ref={section} className="card your-calendars" aria-labelledby={`${id}-title`}>
      <h2 id={`${id}-title`}>On your calendars</h2>
      <div ref={status} tabIndex={-1}>
        {said ? <StatusLine tone={said.tone}>{said.text}</StatusLine> : null}
        {failed ? <StatusLine tone="warn">{failed}</StatusLine> : null}
      </div>
      {!data && !failed ? <p className="muted">Looking at your calendars…</p> : null}
      {data && !data.problem ? (
        <NotesSwitch
          slug={slug}
          who={whom}
          on={data.notes_calendars ?? 0}
          onDone={(outcome) => {
            setSaid(outcome);
            status.current?.focus();
            void Promise.all([reload(), onChanged()]);
          }}
        />
      ) : null}
      {data?.problem ? <CalendarsTrouble problem={data.problem} /> : null}
      {data?.chosen === 0 ? (
        <p>
          See the video meetings on your own calendars here, and send {whom} to the ones you choose. Nobody joins one of
          them until you press Send, or turn on notes for them.
        </p>
      ) : null}
      {data && data.chosen > 0 && !data.problem && data.meetings.length === 0 ? (
        <p className="muted">No meetings with a video link in the next 7 days.</p>
      ) : null}
      {unread > 0 ? (
        <StatusLine tone="warn" still>
          {unread === 1 ? 'One calendar' : `${unread} calendars`} could not be read completely, so a meeting may be
          missing here.
        </StatusLine>
      ) : null}
      {read && read.data.meetings.length > 0 ? (
        <UntrustedCard mark="From your calendars">
          <ul className="meetings" aria-labelledby={`${id}-title`}>
            {read.data.meetings.map((row, i) => {
              const title = untrustedAt(read.untrusted, `meetings[${i}].title`);
              const calendar = untrustedAt(read.untrusted, `meetings[${i}].calendar`);
              const known = row.planned && meetings?.find((one) => one.id === row.planned?.id);
              const state = known?.state ?? row.planned?.state;
              const noted = notesText(row.notes, who);
              const coming = row.notes === 'goes' && state === 'scheduled';
              const plan = coming ? noted : planText(state, who);
              const sendable = plan === null && !NO_SEND.includes(row.notes);
              const planned = row.planned?.id;
              const about = `${id}-${row.id}`;
              return (
                <li key={row.id} className="meeting" data-yours={row.id} aria-labelledby={about}>
                  <div id={about}>
                    <p className="meeting-h">
                      <time dateTime={row.starts_at}>{when(row.starts_at)}</time>
                      <strong>
                        {title ? <UntrustedText {...title} label="Title" said="" bare /> : 'Meeting without a title'}
                      </strong>
                    </p>
                    <p className="small muted">
                      {platformText(row.platform)}
                      {calendar ? (
                        <>
                          {', on '}
                          <UntrustedText {...calendar} label="Calendar" said="" bare />
                        </>
                      ) : null}
                    </p>
                  </div>
                  {plan ? (
                    <StatusLine still tone={plan.tone}>
                      {plan.text}
                    </StatusLine>
                  ) : null}
                  {plan === null && noted ? (
                    <StatusLine still tone={noted.tone}>
                      {noted.text}
                    </StatusLine>
                  ) : null}
                  {plan === null && (row.notes === 'busy' || row.notes === 'left_out') ? (
                    <div className="meeting-actions">
                      <Button aria-disabled={working} aria-describedby={about} onClick={() => void instead(row)}>
                        {row.notes === 'busy' ? 'Take notes here instead' : 'Take notes after all'}
                      </Button>
                      {row.notes === 'busy' && planned ? (
                        <Button
                          variant="secondary"
                          aria-disabled={working}
                          aria-describedby={about}
                          onClick={() => void undo(row, planned)}
                        >
                          Not this one
                        </Button>
                      ) : null}
                    </div>
                  ) : sendable && row.blocked ? (
                    <StatusLine still tone="warn">
                      {who} cannot go into {platformText(row.platform)} yet. Have {whom} dial in by phone, or ask for a
                      Google Meet link.
                    </StatusLine>
                  ) : sendable ? (
                    <div className="meeting-actions">
                      <label className="start-choice">
                        <input
                          type="checkbox"
                          checked={!away.has(row.id)}
                          aria-describedby={about}
                          onChange={(event) => {
                            const next = new Set(away);
                            if (event.target.checked) next.delete(row.id);
                            else next.add(row.id);
                            setAway(next);
                          }}
                        />
                        I will be there myself
                      </label>
                      <Button aria-disabled={working} aria-describedby={about} onClick={() => void send(row)}>
                        Send {whom}
                      </Button>
                    </div>
                  ) : state === 'scheduled' && planned ? (
                    <div className="meeting-actions">
                      <Button
                        variant="secondary"
                        aria-disabled={working}
                        aria-describedby={about}
                        onClick={() => void undo(row, planned)}
                      >
                        {coming ? 'Not this one' : 'Undo'}
                      </Button>
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </UntrustedCard>
      ) : null}
      {choosing ? (
        <Picker
          slug={slug}
          who={whom}
          onDone={(outcome) => {
            setChoosing(false);
            setSaid(outcome);
            status.current?.focus();
            void reload();
          }}
        />
      ) : data || failed ? (
        <div className="meeting-actions">
          <Button variant={data?.chosen === 0 ? 'primary' : 'secondary'} onClick={() => setChoosing(true)}>
            {data?.chosen === 0 ? 'Choose calendars' : 'Change calendars'}
          </Button>
        </div>
      ) : null}
      {sheet}
    </section>
  );
}
