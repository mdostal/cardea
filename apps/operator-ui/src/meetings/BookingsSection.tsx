// Bookings on the Calendar screen: requests that wait for a yes and the meetings Cardea booked.
// PANT-3419: the heading counts only the requests that wait for you, and cancelling a booked meeting asks once
// and says that the guest is told.
// PANT-3434: a meeting that has started offers no cancel, the video link opens in a new tab, the caller's fields are
// label and value rows as on Messages, and a cancelled booking no longer says invitations went out or shows its link.
// Every action runs through the existing `booking.*` operations; caller text is always rendered as
// marked text via `UntrustedText`, never HTML.
import { type FormEvent, useCallback, useEffect, useId, useRef, useState } from 'react';
import { Link } from 'wouter';
import { type BookingRow, type BookingState, type Untrusted, untrustedAt } from '../api/operations';
import { useServices } from '../app/services';
import { Button } from '../components/Button';
import { StatusLine, type Tone } from '../components/StatusLine';
import { UntrustedCard, UntrustedText } from '../components/UntrustedText';
import { guestTime, MAX_PAGE, when } from '../records/text';
import { reconfigurePath } from '../screens/Settings';
import { type RatedItem, useValueRatings, ValueReasons } from '../value/ValueReasons';
import { BOOKINGS_CHANGED, bookingsChanged } from './held';
import { NewMeetingForm, type NewMeetingInput } from './NewMeetingForm';
import { refusal } from './text';

const STATE_TONES: Record<BookingState, Tone> = {
  requested: 'warn',
  booking: 'warn',
  booked: 'ok',
  refused: 'info',
  cancelled: 'info',
  failed: 'bad',
  link_sent: 'ok',
  link_failed: 'bad',
  expired: 'info',
};

const STATE_TEXT: Record<BookingState, string> = {
  requested: 'Waiting for your yes — nothing is booked and no invitation has gone out.',
  booking: 'Booking — not known whether the provider booked it. Check your calendar, then turn it down to clear.',
  booked: 'Booked',
  refused: 'Turned down',
  cancelled: 'Cancelled',
  failed: 'Failed',
  link_sent: 'Booking link sent — the caller chooses a time themselves.',
  link_failed: 'Booking link not delivered — send it to the caller yourself.',
  expired: 'Expired — its time passed without an answer. Nothing was booked.',
};

const CALLER_FIELDS = [
  ['title', 'Meeting title'],
  ['attendee_name', 'Caller name'],
  ['attendee_email', 'Caller email'],
  ['note', 'Booking note'],
  ['brief', 'Operator brief'],
] as const;

/** Says whether booking this sends invitations, to how many people, and whether a video link is added. */
function invitesLine(booking: BookingRow, hasEmail: boolean): string {
  const people = (hasEmail ? 1 : 0) + (booking.guests?.length ?? 0);
  const who = people === 1 ? '1 attendee' : `${people} attendees`;
  const link =
    booking.meeting_link === true
      ? ' with a video link'
      : booking.meeting_link === false
        ? ' without a video link'
        : '';
  const origin = booking.origin === 'operator' ? 'Created by you. ' : '';
  if (booking.meeting_url) return `${origin}Invitations sent to ${who}; video link added.`;
  if (booking.state === 'booked') return `${origin}Invitations sent to ${who}${link}.`;
  return booking.invites_go_out
    ? `${origin}Invitations go to ${who}${link} when booked.`
    : `${origin}No invitations go out until an address is given.`;
}

/** True once the meeting's start time has come: it can no longer be cancelled from here. */
export function hasStarted(booking: BookingRow, now: number = Date.now()): boolean {
  const start = Date.parse(booking.slot_start);
  return Number.isFinite(start) && start <= now;
}

/** The video link as an address a browser can open, or null for anything but http(s). */
export function videoHref(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.href : null;
  } catch {
    return null;
  }
}

/** The `untrusted` paths of each guest's name and email: `bookings[0].guests[1].email`. */
function guestFieldsOf(booking: BookingRow, at: string): Array<[string, 'name' | 'email']> {
  return (booking.guests ?? []).flatMap((_, g) =>
    (['name', 'email'] as const).map((part): [string, 'name' | 'email'] => [`${at}.guests[${g}].${part}`, part]),
  );
}

interface BookingListState {
  bookings: readonly BookingRow[];
  untrusted: Untrusted;
  /** Why it cannot book although a booking calendar is connected, or null. */
  cannotBook: string | null;
}

export function BookingsSection({ slug }: { slug: string }) {
  const { client } = useServices();
  const [list, setList] = useState<BookingListState | null>(null);
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<{ tone: Tone; text: string } | null>(null);
  const [askingEmailFor, setAskingEmailFor] = useState<string | null>(null);
  const [emailInput, setEmailInput] = useState('');
  const [creating, setCreating] = useState(false);
  const [cancelling, setCancelling] = useState<string | null>(null);
  const latest = useRef(0);
  const running = useRef(false);
  const emailFieldId = useId();
  /** The button that takes the focus back once the box or question it opened has closed. */
  const back = useRef<string | null>(null);
  const takesBack = (key: string) => (button: HTMLButtonElement | null) => {
    if (!button || back.current !== key) return;
    back.current = null;
    button.focus();
  };
  // s21: the value rating of each booking, loaded again with the list.
  const ratings = useValueRatings(slug, 'booking', list);

  // A notice links to a row that arrives after the browser first follows the fragment.
  const linked = list?.bookings.find(({ id }) => window.location.hash === `#${slug}/${id}`);
  const anchor = linked && `${slug}/${linked.id}`;
  useEffect(() => {
    if (anchor) document.getElementById(anchor)?.scrollIntoView();
  }, [anchor]);

  const reload = useCallback(async () => {
    const mine = ++latest.current;
    try {
      const result = await client.call('booking.list', { slug, limit: MAX_PAGE });
      if (mine !== latest.current || result.kind !== 'done') return;
      setList({
        bookings: result.data.bookings,
        untrusted: result.untrusted,
        cannotBook: result.data.cannot_book ?? null,
      });
    } catch {
      // Keep quiet if booking operations are unavailable on this listener.
    }
  }, [client, slug]);

  useEffect(() => {
    setList(null);
    setSaid(null);
    setAskingEmailFor(null);
    setEmailInput('');
    void reload();
    const again = () => void reload();
    const visible = () => {
      if (document.visibilityState !== 'hidden') again();
    };
    window.addEventListener('focus', again);
    window.addEventListener(BOOKINGS_CHANGED, again);
    document.addEventListener('visibilitychange', visible);
    return () => {
      latest.current++;
      window.removeEventListener('focus', again);
      window.removeEventListener(BOOKINGS_CHANGED, again);
      document.removeEventListener('visibilitychange', visible);
    };
  }, [reload]);

  const run = async (work: () => Promise<{ tone: Tone; text: string }>) => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setSaid(null);
    try {
      setSaid(await work());
      await reload();
    } catch (error) {
      setSaid({ tone: 'warn', text: refusal(error) });
      void reload();
    } finally {
      bookingsChanged();
      running.current = false;
      setBusy(false);
    }
  };

  const approve = (id: string, email?: string) =>
    void run(async () => {
      await client.call('booking.approve', email ? { slug, id, email } : { slug, id });
      setAskingEmailFor(null);
      setEmailInput('');
      return { tone: 'ok', text: 'Booking approved and scheduled.' };
    });

  const refuse = (id: string) =>
    void run(async () => {
      await client.call('booking.refuse', { slug, id });
      if (askingEmailFor === id) setAskingEmailFor(null);
      return { tone: 'ok', text: 'Booking request turned down.' };
    });

  const cancel = (id: string) =>
    void run(async () => {
      await client.call('booking.cancel', { slug, id });
      setCancelling(null);
      return { tone: 'ok', text: 'Booking cancelled. The guest was sent a cancellation.' };
    });

  const create = (meeting: NewMeetingInput) =>
    void run(async () => {
      const result = await client.call('booking.create', { slug, ...meeting });
      if (result.kind !== 'done') return { tone: 'warn', text: 'The meeting is waiting for approval under Approvals.' };
      setCreating(false);
      return result.data.booking.state === 'booked'
        ? { tone: 'ok', text: 'Meeting booked; invitations sent.' }
        : { tone: 'ok', text: 'Meeting created and held for your approval. Invitations go out when you approve it.' };
    });

  const submitEmail = (event: FormEvent, id: string) => {
    event.preventDefault();
    const trimmed = emailInput.trim();
    if (!trimmed || busy) return;
    approve(id, trimmed);
  };

  if (!list) return null;
  const waiting = list.bookings.filter((booking) => booking.state === 'requested').length;

  return (
    <section className="card" aria-labelledby="bookings-heading">
      <h2 id="bookings-heading">
        Bookings{' '}
        {waiting > 0 ? (
          <span className="small" data-waiting={waiting}>
            {waiting} waiting for your yes
          </span>
        ) : null}
      </h2>
      {list.cannotBook ? (
        <StatusLine tone="warn">
          {list.cannotBook} <Link href={reconfigurePath('booking')}>Choose the booking settings</Link>
        </StatusLine>
      ) : null}
      {said ? <StatusLine tone={said.tone}>{said.text}</StatusLine> : null}
      {creating ? (
        <NewMeetingForm busy={busy} onCreate={create} onClose={() => setCreating(false)} />
      ) : (
        <div className="meeting-actions bookings-new">
          <Button variant="secondary" onClick={() => setCreating(true)}>
            New meeting
          </Button>
        </div>
      )}
      <ul className="meetings" aria-labelledby="bookings-heading">
        {list.bookings.map((booking, index) => {
          const at = `bookings[${index}]`;
          const hasEmail = Boolean(untrustedAt(list.untrusted, `${at}.attendee_email`)?.text.trim());
          const asking = askingEmailFor === booking.id;
          const cancelled = booking.state === 'cancelled';
          const canCancel = booking.state === 'booked' && !hasStarted(booking);
          const video = cancelled ? null : booking.meeting_url;
          const videoUrl = videoHref(video);
          const about = {
            'aria-describedby': `${emailFieldId}-${booking.id}-who ${emailFieldId}-${booking.id}-at`,
          };
          const keep = () => {
            back.current = `cancel ${booking.id}`;
            setCancelling(null);
          };
          return (
            <li
              key={booking.id}
              id={`${slug}/${booking.id}`}
              className="meeting"
              data-booking={booking.id}
              data-state={booking.state}
            >
              <p className="meeting-h">
                <time id={`${emailFieldId}-${booking.id}-at`} dateTime={booking.slot_start}>
                  {when(booking.slot_start)}
                </time>
                <span className="small muted">{guestTime(booking.slot_start, booking.attendee_time_zone)}</span>
              </p>
              <div className="meeting-state">
                <StatusLine still tone={STATE_TONES[booking.state] ?? 'info'}>
                  {STATE_TEXT[booking.state]}
                </StatusLine>
              </div>
              {booking.link_url ? (
                <p className="small" data-booking-link>
                  Link: <code>{booking.link_url}</code>
                  {booking.link_expires_at ? (
                    <>
                      {' '}
                      (expires <time dateTime={booking.link_expires_at}>{when(booking.link_expires_at)}</time>)
                    </>
                  ) : null}
                </p>
              ) : null}
              <div className="booking-fields">
                <UntrustedCard mark="From the guest">
                  {CALLER_FIELDS.map(([field, label]) => {
                    const value = untrustedAt(list.untrusted, `${at}.${field}`);
                    if (!value) return null;
                    const shown = (
                      <UntrustedText
                        key={field}
                        text={value.text}
                        source="party"
                        truncated={value.truncated}
                        label={label}
                      />
                    );
                    return field === 'attendee_name' ? (
                      <span key={field} id={`${emailFieldId}-${booking.id}-who`}>
                        {shown}
                      </span>
                    ) : (
                      shown
                    );
                  })}
                  {guestFieldsOf(booking, at).map(([path, part]) => {
                    const value = untrustedAt(list.untrusted, path);
                    return value ? (
                      <UntrustedText
                        key={path}
                        text={value.text}
                        source="party"
                        truncated={value.truncated}
                        label={`Guest ${part}`}
                      />
                    ) : null;
                  })}
                </UntrustedCard>
              </div>
              {ratings?.bookings.has(booking.id) ? (
                <ValueReasons
                  rated={ratings.bookings.get(booking.id) as RatedItem}
                  untrusted={ratings.untrusted}
                  slug={slug}
                />
              ) : null}
              {booking.invites_go_out !== undefined && !cancelled ? (
                <p className="small muted" data-invites={booking.invites_go_out ? 'yes' : 'no'}>
                  {invitesLine(booking, hasEmail)}
                </p>
              ) : null}
              {video ? (
                <p className="small" data-video-link>
                  Video link:{' '}
                  {videoUrl ? (
                    <a href={videoUrl} target="_blank" rel="noopener noreferrer">
                      {video}
                    </a>
                  ) : (
                    <code>{video}</code>
                  )}
                </p>
              ) : null}
              {asking ? (
                <form className="booking-email-form" onSubmit={(e) => submitEmail(e, booking.id)}>
                  <label htmlFor={`${emailFieldId}-${booking.id}`}>
                    Email address
                    <input
                      id={`${emailFieldId}-${booking.id}`}
                      type="email"
                      required
                      // biome-ignore lint/a11y/noAutofocus: the person just asked for this box by pressing Approve.
                      autoFocus
                      value={emailInput}
                      onChange={(e) => setEmailInput(e.target.value)}
                      placeholder="caller@example.com"
                    />
                  </label>
                  <div className="meeting-actions">
                    <Button type="submit" variant="primary" aria-disabled={busy}>
                      Confirm approval
                    </Button>
                    <Button
                      type="button"
                      variant="secondary"
                      onClick={() => {
                        back.current = `approve ${booking.id}`;
                        setAskingEmailFor(null);
                        setEmailInput('');
                      }}
                    >
                      Cancel
                    </Button>
                  </div>
                </form>
              ) : (
                <div className="meeting-actions">
                  {booking.state === 'requested' ? (
                    <>
                      <Button
                        ref={takesBack(`approve ${booking.id}`)}
                        variant="primary"
                        aria-disabled={busy}
                        {...about}
                        onClick={() => {
                          if (busy) return;
                          if (hasEmail) approve(booking.id);
                          else {
                            setAskingEmailFor(booking.id);
                            setEmailInput('');
                          }
                        }}
                      >
                        Approve
                      </Button>
                      <Button
                        variant="secondary"
                        aria-disabled={busy}
                        {...about}
                        onClick={() => {
                          if (!busy) refuse(booking.id);
                        }}
                      >
                        Turn it down
                      </Button>
                    </>
                  ) : null}
                  {booking.state === 'booking' ? (
                    <Button
                      variant="secondary"
                      aria-disabled={busy}
                      {...about}
                      onClick={() => {
                        if (!busy) refuse(booking.id);
                      }}
                    >
                      Turn it down
                    </Button>
                  ) : null}
                  {canCancel && cancelling !== booking.id ? (
                    <Button
                      ref={takesBack(`cancel ${booking.id}`)}
                      variant="danger"
                      aria-disabled={busy}
                      {...about}
                      onClick={() => setCancelling(booking.id)}
                    >
                      Cancel meeting
                    </Button>
                  ) : null}
                  {canCancel && cancelling === booking.id ? (
                    <div
                      role="alertdialog"
                      aria-modal="false"
                      aria-labelledby={`cancel-${booking.id}`}
                      className="card booking-cancel"
                      onKeyDown={(event) => {
                        if (event.key !== 'Escape') return;
                        event.stopPropagation();
                        keep();
                      }}
                    >
                      <p id={`cancel-${booking.id}`}>
                        Cancel this meeting? The guest is told: a cancellation goes to everyone invited.
                      </p>
                      <div className="actions">
                        <Button
                          variant="secondary"
                          // biome-ignore lint/a11y/noAutofocus: the question takes the focus on the answer that changes nothing.
                          autoFocus
                          onClick={keep}
                        >
                          Keep the meeting
                        </Button>
                        <Button
                          variant="danger"
                          aria-disabled={busy}
                          onClick={() => {
                            if (!busy) cancel(booking.id);
                          }}
                        >
                          Cancel and tell the guest
                        </Button>
                      </div>
                    </div>
                  ) : null}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
