// "Waiting for your yes" (PANT-3416): the selected receptionist's held booking requests, first in the Inbox.
// A held request is a time the assistant offered and the person picked; nothing is booked and no invitation
// goes out until someone approves it here (`booking.approve`) or turns it down (`booking.refuse`). A push for a
// held request opens `/inbox/<id>`, which marks that card. Caller text is rendered as marked text, never HTML.
import { type FormEvent, useEffect, useId, useRef, useState } from 'react';
import { useParams } from 'wouter';
import { untrustedAt } from '../api/operations';
import { ROW_KEYS, RowKeys, rowProps } from '../app/rows';
import { useServices } from '../app/services';
import { Button } from '../components/Button';
import { StatusLine, type Tone } from '../components/StatusLine';
import { UntrustedCard, UntrustedText } from '../components/UntrustedText';
import { bookingsChanged, useHeldRequests } from '../meetings/held';
import { refusal } from '../meetings/text';
import { guestTime, when } from '../records/text';

/** `nested`: inside Home's "Waiting for you", which has the heading already. */
export function HeldBookings({ slug, nested = false }: { slug: string; nested?: boolean }) {
  const Heading = nested ? 'h3' : 'h2';
  const { client } = useServices();
  const { held, untrusted, loaded, reload } = useHeldRequests(slug);
  const { id: linked } = useParams<{ id?: string }>();
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<{ tone: Tone; text: string } | null>(null);
  const [asking, setAsking] = useState<string | null>(null);
  const [email, setEmail] = useState('');
  const running = useRef(false);
  /** The request whose Approve takes the focus back once its email box has closed. */
  const back = useRef<string | null>(null);
  const fieldId = useId();

  const shown = loaded && held.some(({ booking }) => booking.id === linked);
  useEffect(() => {
    if (shown && linked) document.getElementById(`held-${linked}`)?.scrollIntoView();
  }, [shown, linked]);

  if (!loaded || (held.length === 0 && !said)) return null;

  const run = async (work: () => Promise<{ tone: Tone; text: string }>) => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setSaid(null);
    try {
      setSaid(await work());
    } catch (error) {
      setSaid({ tone: 'warn', text: refusal(error) });
    } finally {
      running.current = false;
      setBusy(false);
      await reload();
      bookingsChanged();
    }
  };

  const approve = (id: string, address?: string) =>
    void run(async () => {
      await client.call('booking.approve', address ? { slug, id, email: address } : { slug, id });
      setAsking(null);
      setEmail('');
      return { tone: 'ok', text: 'Approved: it is booked and the invitation has gone out. It is under Meetings.' };
    });

  const turnDown = (id: string) =>
    void run(async () => {
      await client.call('booking.refuse', { slug, id });
      if (asking === id) setAsking(null);
      return { tone: 'ok', text: 'Turned down. Nothing was booked and no invitation went out.' };
    });

  const submit = (event: FormEvent, id: string) => {
    event.preventDefault();
    const address = email.trim();
    if (address && !busy) approve(id, address);
  };

  return (
    <section
      aria-labelledby="held-heading"
      className={nested ? 'inbox-section' : 'inbox-section card'}
      data-testid="held-bookings"
    >
      <Heading id="held-heading" className={nested ? 'visually-hidden' : undefined}>
        {nested ? 'Booking requests' : 'Waiting for your yes'} <span className="small muted">({held.length})</span>
      </Heading>
      {nested ? null : (
        <p className="small muted">Nothing is booked and no invitation has gone out until you approve.</p>
      )}
      {said ? <StatusLine tone={said.tone}>{said.text}</StatusLine> : null}
      <ul className="inbox-cards" aria-label="Waiting for your yes">
        {held.map(({ booking, at }) => {
          const mine = booking.origin === 'operator';
          const title = untrustedAt(untrusted, `${at}.title`);
          const name = untrustedAt(untrusted, `${at}.attendee_name`);
          const address = untrustedAt(untrusted, `${at}.attendee_email`);
          const note = untrustedAt(untrusted, `${at}.note`);
          const hasEmail = Boolean(address?.text.trim());
          const what = `${mine ? 'You made this one. ' : 'The assistant offered this time and the person picked it. '}${
            hasEmail
              ? 'Approving books it and sends the invitation.'
              : 'No email address yet: give one to approve, or the invitation cannot go out.'
          }`;
          const words = (
            <>
              {title ? (
                <UntrustedText
                  inline
                  bare={nested}
                  text={title.text}
                  source={title.source}
                  truncated={title.truncated}
                  label="Meeting title"
                />
              ) : null}
              {name ? (
                <span id={`${fieldId}-${booking.id}-who`}>
                  <UntrustedText
                    inline
                    bare={nested}
                    text={name.text}
                    source="party"
                    truncated={name.truncated}
                    label="Who asked"
                  />
                </span>
              ) : null}
              {address ? (
                <UntrustedText
                  inline
                  bare={nested}
                  text={address.text}
                  source="party"
                  truncated={address.truncated}
                  label="Their email"
                />
              ) : null}
              {note ? (
                <UntrustedText
                  inline
                  bare={nested}
                  text={note.text}
                  source="party"
                  truncated={note.truncated}
                  label="Note"
                />
              ) : null}
            </>
          );
          return (
            <li
              key={booking.id}
              id={`held-${booking.id}`}
              className={nested ? 'waiting-row' : 'meeting'}
              data-held={booking.id}
              aria-current={booking.id === linked ? 'true' : undefined}
              {...rowProps(`/approvals/${encodeURIComponent(booking.id)}`)}
            >
              <RowKeys>
                {nested ? <p className="approval-kind small">Booking request</p> : null}
                <p className="meeting-h">
                  <time id={`${fieldId}-${booking.id}-at`} dateTime={booking.slot_start}>
                    {when(booking.slot_start)}
                  </time>
                  <span className="small muted">{guestTime(booking.slot_start, booking.attendee_time_zone)}</span>
                </p>
                <UntrustedCard mark={mine ? 'Meeting details' : 'From the guest'}>
                  {nested ? <p className="waiting-what">{words}</p> : words}
                </UntrustedCard>
                <p className="small muted">{what}</p>
                {asking === booking.id ? (
                  <form className="booking-email-form" onSubmit={(e) => submit(e, booking.id)}>
                    <label htmlFor={`${fieldId}-${booking.id}`}>
                      Email address
                      <input
                        id={`${fieldId}-${booking.id}`}
                        type="email"
                        required
                        // biome-ignore lint/a11y/noAutofocus: the person just asked for this box by pressing Approve.
                        autoFocus
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        placeholder="caller@example.com"
                      />
                    </label>
                    <div className="meeting-actions">
                      <Button type="submit" variant="primary" aria-disabled={busy}>
                        Approve
                      </Button>
                      <Button
                        type="button"
                        variant="secondary"
                        onClick={() => {
                          back.current = booking.id;
                          setAsking(null);
                        }}
                      >
                        Cancel
                      </Button>
                    </div>
                  </form>
                ) : (
                  <div className="meeting-actions">
                    <Button
                      ref={(button) => {
                        if (!button || back.current !== booking.id) return;
                        back.current = null;
                        button.focus();
                      }}
                      variant="primary"
                      rowKey={ROW_KEYS.approve}
                      aria-disabled={busy}
                      aria-describedby={`${fieldId}-${booking.id}-who ${fieldId}-${booking.id}-at`}
                      onClick={() => {
                        if (busy) return;
                        if (hasEmail) approve(booking.id);
                        else {
                          setAsking(booking.id);
                          setEmail('');
                        }
                      }}
                    >
                      Approve
                    </Button>
                    <Button
                      variant="secondary"
                      rowKey={ROW_KEYS.turnDown}
                      aria-disabled={busy}
                      aria-describedby={`${fieldId}-${booking.id}-who ${fieldId}-${booking.id}-at`}
                      onClick={() => {
                        if (!busy) turnDown(booking.id);
                      }}
                    >
                      Turn it down
                    </Button>
                  </div>
                )}
              </RowKeys>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
