import { useEffect, useState } from 'react';
import type { FollowUpOffer } from '../api/person';
import { useNameOf } from '../app/receptionists';
import { useServices } from '../app/services';
import { AtATerminal } from '../components/AtATerminal';
import { Button } from '../components/Button';
import { StatusLine } from '../components/StatusLine';

export function SetupFollowUp({ slug }: { slug: string }) {
  const { person } = useServices();
  const nameOf = useNameOf();
  const [offer, setOffer] = useState<FollowUpOffer>();
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState(false);
  useEffect(() => {
    let current = true;
    person.setupFollowUp(slug).then(
      (result) => {
        if (current) setOffer(result);
      },
      () => {
        if (current) setProblem(true);
      },
    );
    return () => {
      current = false;
    };
  }, [slug, person]);
  async function book(start: string) {
    setBusy(true);
    try {
      setOffer(await person.setupFollowUp(slug, { start, email: email.trim() }));
    } catch {
      setProblem(true);
    } finally {
      setBusy(false);
    }
  }
  if (!offer?.available) return null;
  return (
    <section className="card stack">
      <h2>Talk again on Google Meet about {nameOf(slug)}</h2>
      {offer.host && !problem && (!offer.booked || offer.link) ? (
        <>
          <p>
            Keep Cardea running. If {offer.host} cannot join by link yet, set that up before the call: no page adds a
            meeting joiner, on purpose.
          </p>
          <AtATerminal command={`cardea meetings joiners add ${offer.host} channel.meet-browser`} />
        </>
      ) : null}
      {offer.booked ? (
        <StatusLine tone={offer.link ? 'ok' : 'warn'}>
          {offer.link ? (
            <a href={offer.link} rel="noreferrer">
              Booked. Open Google Meet
            </a>
          ) : (
            'Booked, but Google did not return a Meet link. Check the invitation. The assistant cannot join automatically.'
          )}
        </StatusLine>
      ) : problem ? (
        <StatusLine tone="warn">Check Bookings before trying again. Refresh to see free times.</StatusLine>
      ) : offer.times?.length ? (
        <>
          <p>Review the first calls and finish any open questions. Choose a time to book and let the helper join.</p>
          <label>
            Send my invitation to
            <input className="field" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
          </label>
          {offer.times.map((start) => (
            <Button
              key={start}
              disabled={busy || !/^\S+@\S+\.\S+$/.test(email.trim())}
              onClick={() => void book(start)}
            >
              Book{' '}
              {new Date(start).toLocaleString(undefined, {
                weekday: 'short',
                month: 'short',
                day: 'numeric',
                hour: 'numeric',
                minute: '2-digit',
                timeZoneName: 'short',
              })}
            </Button>
          ))}
        </>
      ) : (
        <p>No free times found. Check your calendar and try later.</p>
      )}
    </section>
  );
}
