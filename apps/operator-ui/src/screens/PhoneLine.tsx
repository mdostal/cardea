// Getting a phone number, start to end, in the browser (PANT-3453, D110): pick the phone company and paste its
// keys, pick a number you have or one on offer, confirm the purchase in its own step, restart Cardea. The server
// refuses a purchase that this session was not shown a moment ago. A key goes from its box into one request and
// is never read into the page's state. Text from the phone company is rendered as text.
import { type FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'wouter';
import { OperationError } from '../api/client';
import type { PhoneNumbers, PhoneOffer, PhoneLine as State } from '../api/person';
import { useServices } from '../app/services';
import { Button } from '../components/Button';
import { Failed, Loading } from '../components/Loading';
import { StatusLine } from '../components/StatusLine';
import { KEY_KEPT, KeyBoxes, takeKeys } from '../setup/AdapterKeyForm';
import { reconfigurePath, SETTINGS_PATH } from './Settings';

export const PHONE_TITLE = 'Phone line';
export const CONNECT_PHONE = 'Connect';
export const LOOK_FOR_NUMBERS = 'Show numbers';
export const RESTART_NOW = 'Restart Cardea now';
/** How often, and how long, the page asks whether Cardea is back after a restart. */
const BACK_EVERY_MS = 2_000;
const BACK_WITHIN_MS = 90_000;

const words = (error: unknown) => (error instanceof OperationError ? error.message : 'That did not work. Try again.');

export function priceOf(offer: PhoneOffer): string {
  if (offer.price === null) return 'price shown by the phone company';
  return `${offer.price.amount} ${offer.price.currency} a month`;
}

/** Runs one request at a time and keeps what went wrong. */
function useStep() {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const run = async (step: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    try {
      await step();
    } catch (error) {
      setProblem(words(error));
    } finally {
      setBusy(false);
    }
  };
  return { busy, problem, run };
}

export function Company({ slug, line, onLine }: { slug: string; line: State; onLine(line: State): void }) {
  const { person } = useServices();
  const [id, setId] = useState(line.companies.find((one) => one.title === line.company)?.id ?? line.companies[0]?.id);
  const { busy, problem, run } = useStep();
  const company = line.companies.find((one) => one.id === id);
  const connect = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (company === undefined || busy) return;
    const keys = takeKeys(event.currentTarget, company.keys);
    void run(async () => onLine(await person.connectPhone(slug, company.id, keys)));
  };
  return (
    <section className="card" aria-labelledby="phone-company">
      <h2 id="phone-company">1. Your phone company</h2>
      <p>You need an account there. It bills you for the number and the calls. Cardea adds nothing.</p>
      <fieldset disabled={busy}>
        <legend className="sr-only">Phone company</legend>
        {line.companies.map((one) => (
          <label key={one.id} className="opt">
            <input type="radio" name="company" checked={one.id === id} onChange={() => setId(one.id)} />
            <span className="opt-text">
              <span>{one.title}</span>
              <small>{one.about}</small>
            </span>
          </label>
        ))}
      </fieldset>
      {company ? (
        <form key={company.id} className="model-key" onSubmit={connect} autoComplete="off">
          {company.cost ? <p className="small muted">{company.cost}</p> : null}
          <KeyBoxes title="" keys={company.keys} disabled={busy} />
          <p className="small muted">{KEY_KEPT}</p>
          {problem ? <StatusLine tone="bad">{problem}</StatusLine> : null}
          <Button type="submit" disabled={busy}>
            {busy ? 'Checking...' : CONNECT_PHONE}
          </Button>
        </form>
      ) : null}
      <p className="small muted">
        Another phone company? Choose it under <Link href={reconfigurePath('numbers')}>Phone numbers</Link>, then under{' '}
        <Link href={reconfigurePath('channel')}>Calls</Link>, and come back.
      </p>
    </section>
  );
}

export function Numbers({ slug, line, onLine }: { slug: string; line: State; onLine(line: State): void }) {
  const { person } = useServices();
  const [found, setFound] = useState<PhoneNumbers | null>(null);
  const [buying, setBuying] = useState<PhoneOffer | null>(null);
  const { busy, problem, run } = useStep();
  const look = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const typed = new FormData(event.currentTarget);
    const area = String(typed.get('area') ?? '').trim();
    const country = String(typed.get('country') ?? '').trim();
    setBuying(null);
    void run(async () =>
      setFound(
        await person.phoneNumbers(slug, {
          ...(country === '' ? {} : { country }),
          ...(area === '' ? {} : { area_code: area }),
        }),
      ),
    );
  };
  return (
    <section className="card" aria-labelledby="phone-number">
      <h2 id="phone-number">2. Your number</h2>
      <p>{line.company ? `${line.company} is connected. ` : ''}Looking is free. You see the price before you buy.</p>
      <form className="phone-look" onSubmit={look}>
        <label>
          <span className="small">Country (two letters)</span>
          <input className="field" name="country" defaultValue="US" maxLength={2} pattern="[A-Za-z]{2}" required />
        </label>
        <label>
          <span className="small">Area code (optional)</span>
          <input className="field" name="area" inputMode="numeric" pattern="[0-9]{1,6}" />
        </label>
        <Button type="submit" disabled={busy}>
          {busy && buying === null ? 'Looking...' : LOOK_FOR_NUMBERS}
        </Button>
      </form>
      {problem ? <StatusLine tone="bad">{problem}</StatusLine> : null}
      {found?.trial ? (
        <StatusLine tone="warn" still>
          This is a trial account. Callers hear a trial notice first, and only numbers you verified there can be rung.
        </StatusLine>
      ) : null}
      {found && found.owned.length > 0 ? (
        <>
          <h3>Numbers you already have</h3>
          <p className="small muted">Calls to the one you pick will be answered by this assistant from then on.</p>
          <ul className="connections" aria-label="Numbers you already have">
            {found.owned.map((number) => (
              <li key={number}>
                <span className="connection-text">
                  <strong>{number}</strong>
                </span>
                <Button
                  variant="secondary"
                  disabled={busy}
                  aria-label={`Use ${number}`}
                  onClick={() =>
                    run(async () =>
                      onLine(await person.takePhoneNumber(slug, number, line.number !== null || undefined)),
                    )
                  }
                >
                  Use this one
                </Button>
              </li>
            ))}
          </ul>
        </>
      ) : null}
      {found && buying === null ? (
        <>
          <h3>Numbers you can buy</h3>
          {found.offers.length === 0 ? (
            <p>None found there. Try another area code, or leave it empty.</p>
          ) : (
            <ul className="connections" aria-label="Numbers you can buy">
              {found.offers.map((offer) => (
                <li key={offer.number}>
                  <span className="connection-text">
                    <strong>{offer.number}</strong>
                    <span className="small muted">{[offer.place, priceOf(offer)].filter(Boolean).join(', ')}</span>
                  </span>
                  <Button
                    variant="secondary"
                    disabled={busy}
                    aria-label={`Choose ${offer.number}`}
                    onClick={() => setBuying(offer)}
                  >
                    Choose
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </>
      ) : null}
      {buying ? (
        <section className="phone-buy" aria-label="Confirm the purchase">
          <h3>Buy {buying.number}?</h3>
          <p>
            {buying.price === null
              ? `${line.company ?? 'The phone company'} charges for it every month until you cancel it there. It did not tell Cardea the price: check it there first.`
              : `${line.company ?? 'The phone company'} charges ${priceOf(buying)}, plus the calls, until you cancel it there.`}
          </p>
          <div className="actions">
            <Button
              disabled={busy}
              onClick={() =>
                run(async () =>
                  onLine(await person.buyPhoneNumber(slug, buying.number, line.number !== null || undefined)),
                )
              }
            >
              {busy ? 'Buying...' : `Buy ${buying.number}`}
            </Button>
            <Button variant="secondary" disabled={busy} onClick={() => setBuying(null)}>
              Not this one
            </Button>
          </div>
        </section>
      ) : null}
    </section>
  );
}

export function Restart({ slug, line, onLine }: { slug: string; line: State; onLine(line: State): void }) {
  const { person } = useServices();
  const { busy, problem, run } = useStep();
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  const [byHand, setByHand] = useState(!line.can_restart);
  const restart = () =>
    run(async () => {
      if (!(await person.restart(slug))) {
        setByHand(true);
        return;
      }
      const until = Date.now() + BACK_WITHIN_MS;
      while (live.current && Date.now() < until) {
        await new Promise((resolve) => setTimeout(resolve, BACK_EVERY_MS));
        // Not back yet is expected here; the next try asks again.
        const now = await person.phoneLine(slug).catch(() => undefined);
        if (now !== undefined && !now.restart_needed) {
          onLine(now);
          return;
        }
      }
      throw new OperationError('network', 'Cardea is not back yet. Wait a minute, then load this page again.', 0);
    });
  return (
    <section className="card" aria-labelledby="phone-restart">
      <h2 id="phone-restart">3. Switch the line on</h2>
      <p>
        <strong>{line.number}</strong> is yours. Cardea has to restart once before calls can reach it. That takes a few
        seconds and ends any talk going on now.
      </p>
      {problem ? <StatusLine tone="bad">{problem}</StatusLine> : null}
      {byHand ? (
        <p>Close Cardea on the computer it runs on and start it again. Then load this page again.</p>
      ) : (
        <Button disabled={busy} onClick={restart}>
          {busy ? 'Restarting...' : RESTART_NOW}
        </Button>
      )}
    </section>
  );
}

/** A number that was got but not pointed here: the same step again, which buys nothing. */
function Retry({ slug, line, onLine }: { slug: string; line: State; onLine(line: State): void }) {
  const { person } = useServices();
  const { busy, problem, run } = useStep();
  const number = line.number;
  if (number === null) return null;
  return (
    <section className="card">
      <StatusLine tone="bad">{`Calls to ${number} do not reach Cardea yet: ${problem ?? line.problem}`}</StatusLine>
      <Button
        disabled={busy}
        onClick={() =>
          run(async () => {
            await person.phoneNumbers(slug, {});
            onLine(await person.takePhoneNumber(slug, number));
          })
        }
      >
        {busy ? 'Trying...' : 'Try again'}
      </Button>
      <p className="small muted">This does not buy anything.</p>
    </section>
  );
}

export function PhoneLine({ slug }: { slug: string }) {
  const { person } = useServices();
  const [line, setLine] = useState<State | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const load = useCallback(() => {
    setFailed(null);
    person.phoneLine(slug).then(setLine, (error) => setFailed(words(error)));
  }, [person, slug]);
  useEffect(load, [load]);

  const step = () => {
    if (line === null) return failed ? <Failed retry={load}>{failed}</Failed> : <Loading what="the phone line" />;
    const next = { slug, line, onLine: setLine };
    if (line.inside) return <p>This assistant works for your team only, so it gets no phone number.</p>;
    if (line.number !== null && line.problem !== null) return <Retry {...next} />;
    if (line.restart_needed) return <Restart {...next} />;
    if (line.number !== null) {
      return (
        <section className="card">
          <StatusLine tone="ok" still>{`${line.number} is connected.`}</StatusLine>
          <p>
            Call it to try it out. If it does not answer people yet, switch answering on under{' '}
            <Link href={SETTINGS_PATH}>Settings</Link>.
          </p>
        </section>
      );
    }
    return line.connected ? <Numbers {...next} /> : <Company {...next} />;
  };
  return (
    <section aria-labelledby="screen-title" className="phone-line">
      <p className="small">
        <Link href={SETTINGS_PATH}>Back to Settings</Link>
      </p>
      <h1 id="screen-title">{PHONE_TITLE}</h1>
      <p>People call this number and your assistant answers.</p>
      {step()}
    </section>
  );
}
