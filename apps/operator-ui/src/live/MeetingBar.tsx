// The meeting on the live panel (j3-meetings-ui, D46): the badge, the platform, what it is doing, how
// long it has been in of how long it may stay, what the invitation says as marked text, and Leave. It is
// shown while the receptionist gets into a meeting too, when there is no conversation yet. Takeover and
// recording are the panel's own controls, as on a call.
import { useEffect, useMemo, useRef, useState } from 'react';
import type { StreamEvent } from '../api/events';
import type { MeetingRow, Untrusted } from '../api/operations';
import { useServices } from '../app/services';
import { AtATerminal } from '../components/AtATerminal';
import { Button } from '../components/Button';
import { StatusLine } from '../components/StatusLine';
import { MeetingStance } from '../meetings/MeetingStance';
import { MeetingText } from '../meetings/MeetingText';
import { OPENED, openMeeting } from '../meetings/open';
import { fixCommand, fixText, platformText, reasonText, refusal, stateText } from '../meetings/text';
import { useAsk } from '../meetings/useAsk';
import { MAX_PAGE } from '../records/text';
import { openCallScreen, useScreenBase } from '../screen/route';
import { CompanionReplies } from './CompanionReplies';
import { CoverAsk } from './CoverAsk';
import type { Clock } from './LiveHeader';
import { currentMeeting } from './meeting';
import { clock } from './text';
import { WhichIsYou } from './WhichIsYou';

interface Known {
  rows: readonly MeetingRow[];
  untrusted: Untrusted;
}

/** The meetings as listed, read when the panel opens and after every `meeting.state`. */
function useListed(slug: string, changes: number): Known | null {
  const { client } = useServices();
  const [known, setKnown] = useState<Known | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: each change asks again
  useEffect(() => {
    let live = true;
    client.call('meetings.list', { slug, limit: MAX_PAGE }).then(
      (result) => {
        if (live && result.kind === 'done') setKnown({ rows: result.data.meetings, untrusted: result.untrusted });
      },
      () => {
        // The events alone still say that there is a meeting, and Leave works.
      },
    );
    return () => {
      live = false;
    };
  }, [client, slug, changes]);
  return known;
}

/** `meetings.max_minutes`, once there is a meeting; null until it is known. */
function useMaxMinutes(slug: string, wanted: boolean): number | null {
  const { client } = useServices();
  const [minutes, setMinutes] = useState<number | null>(null);
  useEffect(() => {
    if (!wanted) return;
    let live = true;
    client.call('settings.show', { slug }).then(
      (result) => {
        if (!live || result.kind !== 'done') return;
        const value = result.data.settings.find(({ setting }) => setting === 'meetings.max_minutes')?.value;
        if (typeof value === 'number') setMinutes(value);
      },
      () => {
        // The time in the meeting is shown without its limit.
      },
    );
    return () => {
      live = false;
    };
  }, [client, slug, wanted]);
  return minutes;
}

/** The banner while it cannot hear the meeting: what is wrong, and what the operator can do. */
function deafText(cause: string, at: string | undefined): string {
  const why = reasonText('hearing_lost', cause);
  const since =
    at === undefined ? '' : ` since ${new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
  return `${stateText('hearing_lost')}${since}${why ? `: ${why}` : ''}. Nothing is being written down. Take notes yourself, or open the meeting to check its captions and sound.`;
}

/** The banner once the assistant sitting in stopped listening: why, and that it stays stopped. */
function stoppedText(cause: string): string {
  const why = reasonText('listening_stopped', cause);
  return `${stateText('listening_stopped')}${why ? `: ${why}` : ''}. It hears nothing more in this meeting.`;
}

export interface MeetingBarProps {
  slug: string;
  events: readonly StreamEvent[];
  now?: Clock;
}

export function MeetingBar({ slug, events, now = Date.now }: MeetingBarProps) {
  const base = useScreenBase();
  const { client } = useServices();
  const { ask, sheet } = useAsk();
  const told = useMemo(() => events.filter(({ type }) => type === 'meeting.state'), [events]);
  const known = useListed(slug, told.length);
  const current = currentMeeting(told, known?.rows ?? []);
  const id = current?.meeting.id;
  const usingCaptions = told.some(({ meetingId, data }) => {
    const audio = data.audio;
    return (
      meetingId === id &&
      typeof audio === 'object' &&
      audio !== null &&
      'fallback' in audio &&
      ['stt_failed', 'stt_unavailable', 'capture_failed', 'no_audio'].includes(String(audio.fallback))
    );
  });
  const max = useMaxMinutes(slug, id !== undefined);

  const since = useMemo(() => {
    const entered = told.find(({ meetingId, data }) => meetingId === id && data.state === 'in_meeting');
    const started = events.findLast(({ type, data }) => type === 'session.started' && data.runtimeId === 'meeting');
    const at = Date.parse(entered?.at ?? started?.at ?? '');
    return Number.isNaN(at) ? null : at;
  }, [told, events, id]);

  const running = current !== null && !current.meeting.over;
  const [time, setTime] = useState(now);
  useEffect(() => {
    if (!running) return;
    setTime(now());
    const timer = setInterval(() => setTime(now()), 1000);
    return () => clearInterval(timer);
  }, [now, running]);

  const [person, setPerson] = useState('');
  const [pressed, setPressed] = useState<string | null>(null);
  // The same at once: two presses can come before the page is drawn again.
  const sent = useRef<string | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  // Another meeting: what was pressed or refused belongs to the one before.
  // biome-ignore lint/correctness/useExhaustiveDependencies: it is the change that clears it
  useEffect(() => {
    sent.current = null;
    setPerson('');
    setPressed(null);
    setSaid(null);
  }, [id]);

  if (current === null) return null;
  const { meeting, row, index } = current;
  const ref = { slug, id: meeting.id };
  const presence = events.findLast(
    (event) => event.type === 'cover.presence' && event.data.meetingId === meeting.id,
  )?.data;
  const here = async () => {
    try {
      await client.call('meetings.here', ref);
    } catch (error) {
      setSaid(refusal(error));
    }
  };
  const leaving = pressed === meeting.id;

  const waiting = new Set<string>();
  for (const event of events) {
    if (event.type !== 'meeting.knock' || event.meetingId !== meeting.id) continue;
    const guest = event.untrusted.name;
    if (!guest || guest.truncated) continue;
    if (event.data.waiting === true) waiting.add(guest.text);
    else waiting.delete(guest.text);
  }
  const decide = async (name: string, deny: boolean) => {
    const action = deny ? 'Deny' : 'Admit';
    setSaid(null);
    try {
      await client.call(
        'meetings.admit',
        { ...ref, name, deny },
        {
          confirm: ask({
            title: `${action} this guest?`,
            detail: 'Display names are supplied by guests and do not prove identity.',
            action,
          }),
        },
      );
    } catch (error) {
      setSaid(refusal(error));
    }
  };

  const control = async (action: 'end_for_all' | 'remove_person' | 'remove_recorders') => {
    const label = action.replaceAll('_', ' ');
    try {
      const answer = await client.call(
        'meetings.tool',
        { ...ref, action, ...(action === 'remove_person' ? { person } : {}) },
        {
          confirm: ask({
            title: 'Confirm host action',
            detail:
              action === 'remove_person'
                ? `Remove ${person}? Display names do not prove identity.`
                : `Do you want to ${label}?`,
            action: label,
          }),
        },
      );
      if (answer.kind === 'done') setSaid(answer.data.result);
    } catch (error) {
      setSaid(refusal(error));
    }
  };
  const leave = async (handedOver: boolean) => {
    if (sent.current === meeting.id) return;
    sent.current = meeting.id;
    setPressed(meeting.id);
    setSaid(null);
    try {
      await client.call('meetings.leave', handedOver ? { ...ref, handed_over: true } : ref);
    } catch (error) {
      sent.current = null;
      setPressed(null);
      setSaid(refusal(error, 'That did not work. Cardea is still in the meeting; try again.'));
    }
  };
  const open = async () => {
    try {
      setSaid(OPENED[await openMeeting(client, ref)]);
    } catch (error) {
      setSaid(refusal(error));
    }
  };

  const reason = reasonText(meeting.state, meeting.reason);
  const fix = fixText(meeting.reason, slug);
  const inside = ['in_meeting', 'operator_asked', 'changing_room', 'in_room', 'sitting_in'].includes(meeting.state);
  const elapsed = inside && since !== null ? clock(time - since) : null;
  return (
    <section className="meeting-bar" aria-label="Meeting" data-meeting={meeting.id} data-state={meeting.state}>
      <p className="meeting-h">
        <span className="badge info">Meeting</span>
        {row ? <strong>{platformText(row.platform)}</strong> : null}
        {elapsed ? (
          <span className="small" data-elapsed>
            {elapsed}
            {/* Only taking notes it may stay longer than the setting's own hour (PANT-4249). */}
            {max === null || (since !== null && time - since > max * 60_000)
              ? ' in the meeting'
              : ` of ${max} min at most`}
          </span>
        ) : null}
      </p>
      {inside && usingCaptions && (
        <StatusLine tone="warn">Audio transcription unavailable. Listening through Meet captions.</StatusLine>
      )}
      <StatusLine tone={meeting.state === 'failed' ? 'bad' : meeting.state === 'operator_asked' ? 'warn' : 'info'}>
        {leaving && !meeting.over ? 'Leaving the meeting' : stateText(meeting.state)}
        {reason ? `: ${reason}` : null}
      </StatusLine>
      {fix ? (
        <p className="small" data-fix>
          {fix}
        </p>
      ) : null}
      {fix && fixCommand(meeting.reason) ? <AtATerminal command={fixCommand(meeting.reason)} /> : null}
      {inside && !meeting.over && meeting.state !== 'sitting_in' ? (
        <>
          <MeetingStance
            key={`s-${meeting.id}`}
            slug={slug}
            of={{ id: meeting.id }}
            label="In this meeting"
            follow
            // Cover for me has its own line about that, below.
            asksHere={presence === undefined}
          />
          <WhichIsYou key={`w-${meeting.id}`} slug={slug} meetingId={meeting.id} events={events} />
        </>
      ) : null}
      {meeting.over ? null : <CoverAsk key={meeting.id} slug={slug} meetingId={meeting.id} events={events} />}
      {meeting.state === 'sitting_in' && !meeting.over ? (
        <CompanionReplies key={`c-${meeting.id}`} slug={slug} meetingId={meeting.id} events={events} />
      ) : null}
      {meeting.deaf !== undefined && !meeting.over ? (
        <div className="meeting-deaf" role="alert" data-hearing="lost">
          <StatusLine tone="warn" still>
            {deafText(meeting.deaf, meeting.deafAt)}
          </StatusLine>
        </div>
      ) : null}
      {meeting.unseen && !meeting.over ? (
        <div className="meeting-deaf" role="alert" data-camera="lost">
          <StatusLine tone="warn" still>
            {stateText('camera_lost')}. They see an empty tile. Cardea keeps trying to turn the camera on.
          </StatusLine>
        </div>
      ) : null}
      {meeting.waitingForGuest && !meeting.over ? (
        <div className="meeting-deaf" role="status" data-guest={meeting.guestLate ? 'late' : 'waiting'}>
          <StatusLine tone={meeting.guestLate ? 'warn' : 'info'} still>
            {stateText('waiting_for_guest')}.{' '}
            {meeting.guestLate
              ? 'The guest has not come yet, and you were told. It waits until the booked end or the time you set.'
              : 'Nobody but the receptionist, or a note-taker, is there yet. It says its opening line when somebody comes.'}
          </StatusLine>
        </div>
      ) : null}
      {meeting.stopped !== undefined && !meeting.over ? (
        <div className="meeting-deaf" role="status" data-listening="stopped">
          <StatusLine tone="info" still>
            {stoppedText(meeting.stopped)}
          </StatusLine>
        </div>
      ) : null}
      {row && known ? <MeetingText untrusted={known.untrusted} at={`meetings[${index}]`} /> : null}
      {meeting.over ? null : (
        <div className="meeting-actions">
          <Button variant={meeting.state === 'operator_asked' ? 'primary' : 'secondary'} onClick={open}>
            Open the meeting
          </Button>
          <Button variant="secondary" data-call-screen onClick={() => openCallScreen(base, slug, meeting.id)}>
            Call screen
          </Button>
          {inside && presence && (
            <>
              <StatusLine tone="info">
                {presence.reason === 'timeout'
                  ? 'Nobody confirmed you were absent. Taking notes only.'
                  : presence.state === 'present'
                    ? 'You count as present. Taking notes only.'
                    : presence.state === 'missing'
                      ? 'You have not joined yet.'
                      : 'Waiting to confirm whether you have joined.'}
              </StatusLine>
              <Button variant="secondary" onClick={here}>
                I am here
              </Button>
            </>
          )}
          {inside && (
            <details>
              <summary>Host controls</summary>
              <Button onClick={() => control('end_for_all')}>End for everyone</Button>
              <Button onClick={() => control('remove_recorders')}>Remove recorders</Button>
              <label>
                Participant display name
                <input value={person} onChange={(event) => setPerson(event.target.value)} />
              </label>
              <Button disabled={!person.trim()} onClick={() => control('remove_person')}>
                Remove participant
              </Button>
            </details>
          )}
          <Button variant="secondary" aria-disabled={leaving} onClick={() => leave(true)}>
            I am in it, leave
          </Button>
          <Button variant="danger" aria-disabled={leaving} onClick={() => leave(false)}>
            Leave
          </Button>
        </div>
      )}
      {inside &&
        [...waiting].map((name) => (
          <div key={name} className="meeting-actions">
            <span>
              Guest waiting · <bdi>{name}</bdi>
            </span>
            <Button onClick={() => decide(name, false)}>Admit</Button>
            <Button variant="danger" onClick={() => decide(name, true)}>
              Deny
            </Button>
          </div>
        ))}
      {sheet}
      {said ? <StatusLine tone="warn">{said}</StatusLine> : null}
    </section>
  );
}
