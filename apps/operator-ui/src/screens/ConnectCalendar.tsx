// Connecting the calendar people book on, start to end, in the browser (D49, D110): Cal.com and Calendly first. Paste
// a key, see the account's own event types and hours, pick what callers are offered, see the next free times it would
// really offer, connect, for this assistant and any others at once. The key goes from its box into one request and is
// never read into the page's state. Names and times from the account are rendered as text.
// Google Calendar is a third choice here: one sign-in for the whole install, straight to Google's page (PANT-3661).
import { type FormEvent, useCallback, useEffect, useState } from 'react';
import { Link } from 'wouter';
import type { BookingAccountTried, BookingProvider, BookingState } from '../api/person';
import { useReceptionists } from '../app/receptionists';
import { useServices } from '../app/services';
import { Button } from '../components/Button';
import { Failed, Loading } from '../components/Loading';
import { StatusLine } from '../components/StatusLine';
import { KEY_KEPT, KeyBoxes, takeKeys } from '../setup/AdapterKeyForm';
import { BackLink, useFromSetup } from '../setup/BackToSetup';
import { BACK_TO_SETUP, SETUP_RETURN_PATH } from '../setup/paths';
import { GoogleConnect } from './GoogleConnect';
import { reconfigurePath } from './Settings';
import { useStep, words } from './step';

export const CONNECT_CALENDAR_TITLE = 'Connect your calendar';
export const SHOW_EVENTS = 'Connect';
export const USE_IT = 'Use this for bookings';

const ABOUT: Record<BookingProvider['id'], string> = {
  calcom: 'Also when your booking page has your own web address. Free plan is fine.',
  calendly: 'Free or paid plan.',
};
const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

/** "Mon to Fri 09:00 to 17:00", days that follow each other written as one stretch. */
export function hoursInWords(hours: BookingAccountTried['untrusted']['hours']): string[] {
  return hours.map(({ days, from, to }) => {
    const known = days.map((day) => DAYS.indexOf(day)).sort((a, b) => a - b);
    const short = (at: number) => (DAYS[at] ?? '').slice(0, 3);
    const run = known.length > 2 && known.every((day, at) => day >= 0 && day === (known[0] ?? 0) + at);
    const when = run
      ? `${short(known[0] ?? 0)} to ${short(known.at(-1) ?? 0)}`
      : known.includes(-1)
        ? days.join(', ')
        : known.map(short).join(', ');
    return `${when} ${from} to ${to}`;
  });
}

/** A free time as the operator reads it, in the time zone the calendar uses. */
export function timeInWords(start: string, timeZone: string): string {
  return new Intl.DateTimeFormat(undefined, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
    timeZone,
  }).format(new Date(start));
}

/** Pasting the key of one account. */
function Key({
  slug,
  provider,
  onTried,
}: {
  slug: string;
  provider: BookingProvider;
  onTried(tried: BookingAccountTried): void;
}) {
  const { person } = useServices();
  const { busy, problem, run } = useStep();
  const [paid, setPaid] = useState(false);
  const [server, setServer] = useState('');
  const send = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    const key = takeKeys(event.currentTarget, [provider.key])[provider.key.name] ?? '';
    void run(async () =>
      onTried(
        await person.tryBookingAccount(slug, {
          provider: provider.id,
          key,
          ...(provider.id === 'calcom' && server.trim() !== '' ? { server: server.trim() } : {}),
          ...(provider.id === 'calendly' ? { paid_plan: paid } : {}),
        }),
      ),
    );
  };
  return (
    <form className="model-key" onSubmit={send} autoComplete="off">
      <ol className="connect-steps">
        {provider.steps.map((step) => (
          <li key={step.text}>
            {step.url ? (
              <a href={step.url} target="_blank" rel="noopener noreferrer">
                {step.text}
              </a>
            ) : (
              step.text
            )}
          </li>
        ))}
      </ol>
      <KeyBoxes title="" keys={[provider.key]} disabled={busy} />
      {provider.id === 'calendly' ? (
        <label className="opt">
          <input type="checkbox" checked={paid} onChange={(event) => setPaid(event.target.checked)} />
          <span className="opt-text">
            <span>I have a paid Calendly plan</span>
            <small>The free plan takes five bookings a day. After that, a request waits for you.</small>
          </span>
        </label>
      ) : (
        <details>
          <summary>I run my own Cal.com server</summary>
          <label>
            <span className="small">Its address. Not needed for a booking page with your own web address.</span>
            <input
              className="field"
              type="url"
              value={server}
              placeholder="https://www.example.com/"
              onChange={(event) => setServer(event.target.value)}
            />
          </label>
        </details>
      )}
      <p className="small muted">{KEY_KEPT}</p>
      {problem ? <StatusLine tone="bad">{problem}</StatusLine> : null}
      <Button type="submit" disabled={busy}>
        {busy ? `Asking ${provider.title}...` : SHOW_EVENTS}
      </Button>
    </form>
  );
}

/** Picking what callers are offered, with the next free times the account really gives for it. */
function Choose({
  slug,
  title,
  tried,
  onDone,
  onBack,
}: {
  slug: string;
  title: string;
  tried: BookingAccountTried;
  onDone(connected: string[]): void;
  onBack(): void;
}) {
  const { person } = useServices();
  const { list, nameOf } = useReceptionists();
  const { busy, problem, run } = useStep();
  const { events, hours } = tried.untrusted;
  const [event, setEvent] = useState(events.length === 1 ? (events[0]?.id ?? '') : '');
  const [zone, setZone] = useState(tried.time_zone);
  const [also, setAlso] = useState<readonly string[]>([]);
  const [times, setTimes] = useState<{ of: string; list?: string[]; problem?: string } | null>(null);
  const others = (list ?? []).filter((one) => one.slug !== slug);

  useEffect(() => {
    if (event === '') return;
    let live = true;
    setTimes(null);
    // After typing in the time zone rests, not for every letter of it.
    const timer = setTimeout(() => {
      person.bookingTimes(slug, tried.tried, event, zone).then(
        (list) => live && setTimes({ of: event, list }),
        (error: unknown) => live && setTimes({ of: event, problem: words(error) }),
      );
    }, 300);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [person, slug, tried, event, zone]);

  const connect = () =>
    run(async () => onDone(await person.connectBooking(slug, tried.tried, { event, time_zone: zone, also })));

  return (
    <section className="card" aria-labelledby="booking-event">
      <StatusLine tone="ok" still>{`${title} is connected. Now choose what callers can book.`}</StatusLine>
      <h2 id="booking-event">What can callers book?</h2>
      <fieldset disabled={busy}>
        <legend className="sr-only">Event type</legend>
        {events.map((one) => (
          <label key={one.id} className="opt">
            <input type="radio" name="event" checked={one.id === event} onChange={() => setEvent(one.id)} />
            <span className="opt-text">
              <span>{one.title}</span>
              <small>
                {one.minutes} minutes{one.page ? ` · ${one.page.replace(/^https:\/\//, '')}` : ''}
              </small>
            </span>
          </label>
        ))}
      </fieldset>
      <p className="small">
        {hours.length > 0 ? (
          <>
            Your hours in {title}: <strong>{hoursInWords(hours).join('; ')}</strong>.{' '}
          </>
        ) : null}
        Hours, breaks and days off stay in {title}. Change them there and they count here at once.
      </p>
      <label>
        <span className="small">Time zone</span>
        <input className="field" value={zone} onChange={(change) => setZone(change.target.value)} />
      </label>
      {event === '' ? null : (
        <div className="booking-times" aria-live="polite">
          <h3>What it would offer next</h3>
          {times === null ? (
            <p className="muted">Looking up your free times...</p>
          ) : times.problem !== undefined ? (
            <StatusLine tone="bad">{times.problem}</StatusLine>
          ) : times.list?.length ? (
            <ul>
              {times.list.map((start) => (
                <li key={start}>{timeInWords(start, zone)}</li>
              ))}
            </ul>
          ) : (
            <p>No free time in the next two weeks. Open more hours in {title}, or choose another event.</p>
          )}
        </div>
      )}
      {others.length > 0 ? (
        <fieldset disabled={busy}>
          <legend>Use it for these too</legend>
          {others.map((one) => (
            <label key={one.slug} className="opt">
              <input
                type="checkbox"
                checked={also.includes(one.slug)}
                onChange={(change) =>
                  setAlso((now) =>
                    change.target.checked ? [...now, one.slug] : now.filter((other) => other !== one.slug),
                  )
                }
              />
              <span className="opt-text">{nameOf(one.slug)}</span>
            </label>
          ))}
        </fieldset>
      ) : null}
      {problem ? <StatusLine tone="bad">{problem}</StatusLine> : null}
      <div className="actions">
        <Button variant="secondary" onClick={onBack} disabled={busy}>
          Back
        </Button>
        <Button onClick={connect} disabled={busy || event === '' || times?.list === undefined}>
          {busy ? 'Connecting...' : USE_IT}
        </Button>
      </div>
    </section>
  );
}

type Picked = BookingProvider['id'] | 'google' | null;

export function ConnectCalendar({ slug }: { slug: string }) {
  const { person } = useServices();
  const { nameOf } = useReceptionists();
  const fromSetup = useFromSetup();
  const [state, setState] = useState<BookingState | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [picked, setPicked] = useState<Picked>(null);
  const [tried, setTried] = useState<BookingAccountTried | null>(null);
  const [done, setDone] = useState<string[] | null>(null);
  const { busy, problem, run } = useStep();
  const load = useCallback(() => {
    setFailed(null);
    person.booking(slug).then(setState, (error) => setFailed(words(error)));
  }, [person, slug]);
  useEffect(load, [load]);

  const provider = state?.providers.find((one) => one.id === picked);
  const titleOf = (id: string) => state?.providers.find((one) => one.id === id)?.title ?? id;

  const body = () => {
    if (state === null) return failed ? <Failed retry={load}>{failed}</Failed> : <Loading what="your calendar" />;
    if (done !== null) {
      return (
        <section className="card" aria-labelledby="booking-done">
          <h2 id="booking-done">Your calendar is connected</h2>
          <StatusLine tone="ok" still>{`${done.map(nameOf).join(', ')} can offer your free times now.`}</StatusLine>
          <p>
            When a caller picks a time, it waits for your yes on Home and in Calendar. Nothing is booked before that.
          </p>
          <div className="actions start">
            {fromSetup ? (
              <Link href={SETUP_RETURN_PATH} className="btn btn-primary">
                {BACK_TO_SETUP}
              </Link>
            ) : (
              <Link href="/talk" className="btn btn-primary">
                Try it: ask for a meeting
              </Link>
            )}
            <Link href="/calendar" className="btn btn-secondary">
              Open Calendar
            </Link>
          </div>
          <p className="small">
            Should it join your online meetings too?{' '}
            <Link href={reconfigurePath('calendar')}>Choose which meetings it joins</Link>
          </p>
        </section>
      );
    }
    if (tried !== null) {
      return (
        <Choose
          key={tried.tried}
          slug={slug}
          title={titleOf(tried.provider)}
          tried={tried}
          onDone={setDone}
          onBack={() => setTried(null)}
        />
      );
    }
    return (
      <>
        {state.connected ? (
          <section className="card">
            <StatusLine tone="ok" still>{`${state.connected.title} is connected.`}</StatusLine>
            <p>Choose below to change what callers can book, or to use another account.</p>
          </section>
        ) : null}
        <section className="card" aria-labelledby="booking-where">
          <h2 id="booking-where">Where do people book you?</h2>
          {state.accounts.length > 0 ? (
            <div className="same-account">
              {state.accounts.map((one) => (
                <Button
                  key={one.receptionist}
                  variant="secondary"
                  disabled={busy}
                  onClick={() => run(async () => setTried(await person.sameBookingAccount(slug, one.receptionist)))}
                >
                  {one.receptionist === slug
                    ? `Change the event on ${one.title}`
                    : `Use the ${one.title} account of ${nameOf(one.receptionist)}`}
                </Button>
              ))}
              {problem ? <StatusLine tone="bad">{problem}</StatusLine> : null}
            </div>
          ) : null}
          <fieldset>
            <legend className="sr-only">Calendar</legend>
            {state.providers.map((one) => (
              <label key={one.id} className="opt">
                <input type="radio" name="provider" checked={picked === one.id} onChange={() => setPicked(one.id)} />
                <span className="opt-text">
                  <span>{one.title}</span>
                  <small>{ABOUT[one.id]}</small>
                </span>
              </label>
            ))}
            <label className="opt">
              <input type="radio" name="provider" checked={picked === 'google'} onChange={() => setPicked('google')} />
              <span className="opt-text">
                <span>Google Calendar</span>
                <small>
                  No booking page yet. Cardea finds free times itself. One sign-in at Google for all your receptionists.
                </small>
              </span>
            </label>
          </fieldset>
          {provider ? <Key key={provider.id} slug={slug} provider={provider} onTried={setTried} /> : null}
        </section>
        {picked === 'google' ? (
          <GoogleConnect slug={slug} onDone={setDone} onQuick={() => setPicked('calcom')} />
        ) : null}
      </>
    );
  };

  return (
    <section aria-labelledby="screen-title" className="connect-calendar">
      <p className="small">
        <BackLink href="/calendar">Back to Calendar</BackLink>
      </p>
      <h1 id="screen-title">{CONNECT_CALENDAR_TITLE}</h1>
      <p>{nameOf(slug)} offers your free times to callers. You say yes before anything is booked.</p>
      {body()}
    </section>
  );
}
