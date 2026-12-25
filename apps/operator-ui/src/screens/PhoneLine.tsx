// Settings > Phone line (PANT-3453, D110): a signed-in person gives the selected receptionist a phone line without a
// terminal. They pick the phone company and paste its keys, pick a number the account has or one on offer with its
// monthly price, and buy it in a step of its own that names the number and that price. Then they restart Cardea
// from here so calls arrive. The keys go from the password boxes into one request and are never in the page's state.
// An inside role gets no phone line; a receptionist gets one number.
import { type FormEvent, useCallback, useEffect, useState } from 'react';
import { Link } from 'wouter';
import { OperationError } from '../api/client';
import type { PhoneLine as Line, MonthlyPrice, PhoneBought, PhoneNumbers, PhoneRestart } from '../api/person';
import { useSelection, useServices } from '../app/services';
import { Button } from '../components/Button';
import { EmptyState } from '../components/EmptyState';
import { Failed, Loading } from '../components/Loading';
import { StatusLine } from '../components/StatusLine';
import { AdapterKeyForm, KEY_KEPT, KeyBoxes, takeKeys } from '../setup/AdapterKeyForm';

export const PHONE_LINE_PATH = '/settings/phone';
export const PHONE_LINE_TITLE = 'Phone line';
export const SAVE_CARRIER = 'Save and check';
export const SHOW_NUMBERS = 'Show numbers';
export const BUY = 'Buy';
export const USE = 'Use this number';
export const RESTART = 'Restart Cardea';

/** A monthly price in plain words; a company that quotes on request says so. */
export function priceText(price: MonthlyPrice | null): string {
  return price === null ? 'price on request from the phone company' : `${price.amount} ${price.currency} a month`;
}

const messageOf = (error: unknown, fallback: string) => (error instanceof OperationError ? error.message : fallback);

/** The number the person chose, waiting for its own Buy (or Use) press. */
type Chosen = { e164: string; price: MonthlyPrice | null; owned: boolean };

function CarrierForm({ line, onSaved }: { line: Line; onSaved(): void }) {
  const { person } = useServices();
  const [carrier, setCarrier] = useState(line.carrier ?? line.carriers[0]?.id ?? '');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const chosen = line.carriers.find((one) => one.id === carrier);

  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (chosen === undefined || busy) return;
    const keys = takeKeys(event.currentTarget, chosen.keys);
    setBusy(true);
    setProblem(null);
    try {
      await person.phoneCarrier(line.receptionist, chosen.id, keys);
      onSaved();
    } catch (error) {
      setProblem(messageOf(error, 'Not saved. Try again.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="card phone-carrier" onSubmit={save} autoComplete="off" aria-label="Phone company">
      <h2>1. Phone company</h2>
      <label>
        <span className="small">Your phone company</span>
        <select className="field" value={carrier} disabled={busy} onChange={(event) => setCarrier(event.target.value)}>
          {line.carriers.map((one) => (
            <option key={one.id} value={one.id}>
              {one.name}
            </option>
          ))}
        </select>
      </label>
      {chosen ? <KeyBoxes key={chosen.id} title={chosen.name} keys={chosen.keys} disabled={busy} /> : null}
      <p className="small muted">{KEY_KEPT}</p>
      {problem ? <StatusLine tone="bad">{problem}</StatusLine> : null}
      <Button type="submit" disabled={busy || chosen === undefined}>
        {busy ? 'Checking...' : SAVE_CARRIER}
      </Button>
    </form>
  );
}

function NumberPicker({ line, onBought }: { line: Line; onBought(bought: PhoneBought): void }) {
  const { person } = useServices();
  const [country, setCountry] = useState('US');
  const [areaCode, setAreaCode] = useState('');
  const [found, setFound] = useState<PhoneNumbers | null>(null);
  const [chosen, setChosen] = useState<Chosen | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const look = async (event?: FormEvent<HTMLFormElement>) => {
    event?.preventDefault();
    setBusy(true);
    setProblem(null);
    setChosen(null);
    try {
      setFound(await person.phoneNumbers(line.receptionist, country.trim(), areaCode.trim()));
    } catch (error) {
      setProblem(messageOf(error, 'The numbers could not be shown. Try again.'));
    } finally {
      setBusy(false);
    }
  };

  const buy = async () => {
    if (chosen === null || busy) return;
    setBusy(true);
    setProblem(null);
    try {
      onBought(
        await person.phoneBuy(line.receptionist, {
          number: chosen.e164,
          country: country.trim(),
          price: chosen.price,
          owned: chosen.owned,
        }),
      );
    } catch (error) {
      // The price moved or the number went: nothing was bought, so the list is shown again from the company.
      setProblem(messageOf(error, 'Nothing was bought. Try again.'));
      setChosen(null);
      setFound(null);
    } finally {
      setBusy(false);
    }
  };

  if (chosen !== null) {
    return (
      <section className="card phone-confirm" aria-label="Confirm the number">
        <h2>3. {chosen.owned ? 'Use this number?' : 'Buy this number?'}</h2>
        {chosen.owned ? (
          <p>
            <strong>{chosen.e164}</strong> is already yours with this phone company. Nothing is bought.
          </p>
        ) : (
          <p>
            Buy <strong>{chosen.e164}</strong> for <strong>{priceText(chosen.price)}</strong>. The phone company bills
            it to your account every month until you give the number back there.
          </p>
        )}
        {problem ? <StatusLine tone="bad">{problem}</StatusLine> : null}
        <div className="actions">
          <Button
            onClick={buy}
            disabled={busy}
            aria-label={
              chosen.owned ? `${USE}: ${chosen.e164}` : `${BUY} ${chosen.e164} for ${priceText(chosen.price)}`
            }
          >
            {busy ? 'Working...' : chosen.owned ? USE : `${BUY} for ${priceText(chosen.price)}`}
          </Button>
          <Button variant="secondary" onClick={() => setChosen(null)} disabled={busy}>
            Back
          </Button>
        </div>
      </section>
    );
  }

  return (
    <section className="card phone-numbers" aria-label="Pick a number">
      <h2>2. Pick a number</h2>
      <form className="actions" onSubmit={look}>
        <label>
          <span className="small">Country (two letters)</span>
          <input
            className="field"
            value={country}
            maxLength={2}
            disabled={busy}
            onChange={(event) => setCountry(event.target.value)}
          />
        </label>
        <label>
          <span className="small">Area code (optional)</span>
          <input
            className="field"
            value={areaCode}
            inputMode="numeric"
            maxLength={5}
            disabled={busy}
            onChange={(event) => setAreaCode(event.target.value)}
          />
        </label>
        <Button type="submit" disabled={busy}>
          {busy ? 'Asking the phone company...' : SHOW_NUMBERS}
        </Button>
      </form>
      {problem ? <StatusLine tone="bad">{problem}</StatusLine> : null}
      {found ? (
        <>
          {found.owned.length > 0 ? (
            <>
              <h3>Numbers you already have</h3>
              <ul className="settings" aria-label="Numbers you already have">
                {found.owned.map((one) => (
                  <li key={one.e164} className="setting">
                    <span className="setting-name">{one.e164}</span>
                    <Button
                      variant="secondary"
                      onClick={() => setChosen({ e164: one.e164, price: null, owned: true })}
                      aria-label={`Choose ${one.e164}`}
                    >
                      Choose
                    </Button>
                  </li>
                ))}
              </ul>
            </>
          ) : null}
          <h3>Numbers on offer</h3>
          {found.offers.length === 0 ? (
            <p className="muted">None on offer here. Try another area code or leave it empty.</p>
          ) : (
            <ul className="settings" aria-label="Numbers on offer">
              {found.offers.map((offer) => (
                <li key={offer.e164} className="setting">
                  <span className="setting-name">{offer.e164}</span>{' '}
                  <span className="setting-value">
                    {[offer.locality, priceText(offer.monthly_price)].filter(Boolean).join(', ')}
                  </span>
                  <Button
                    variant="secondary"
                    onClick={() => setChosen({ e164: offer.e164, price: offer.monthly_price, owned: false })}
                    aria-label={`Choose ${offer.e164}`}
                  >
                    Choose
                  </Button>
                </li>
              ))}
            </ul>
          )}
          <p className="small muted">Choosing a number buys nothing. You confirm it on the next step.</p>
        </>
      ) : null}
    </section>
  );
}

function Restart({ line }: { line: Line }) {
  const { person } = useServices();
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<PhoneRestart | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const restart = async () => {
    setBusy(true);
    setProblem(null);
    try {
      setResult(await person.restart());
    } catch (error) {
      setProblem(messageOf(error, 'Cardea could not be restarted from here.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="card phone-restart" aria-label="Restart Cardea">
      <h2>Restart Cardea</h2>
      <p>Calls to {line.number} arrive once Cardea has restarted.</p>
      {result?.restarted ? (
        <StatusLine tone="ok">Cardea is restarting. This page reconnects in a moment.</StatusLine>
      ) : result ? (
        <StatusLine tone="warn">{result.how}</StatusLine>
      ) : null}
      {problem ? <StatusLine tone="bad">{problem}</StatusLine> : null}
      {result?.restarted ? null : (
        <Button onClick={restart} disabled={busy}>
          {busy ? 'Restarting...' : RESTART}
        </Button>
      )}
    </section>
  );
}

export function PhoneLineSettings({ slug }: { slug: string }) {
  const { person } = useServices();
  const [line, setLine] = useState<Line | null | undefined>(undefined);
  const [problem, setProblem] = useState<string | null>(null);
  const [changing, setChanging] = useState(false);
  const [bought, setBought] = useState<PhoneBought | null>(null);

  const load = useCallback(() => {
    person.phoneLine(slug).then(
      (found) => {
        setLine(found);
        setChanging(false);
      },
      (error) => {
        setProblem(messageOf(error, 'The phone line could not be read.'));
        setLine(null);
      },
    );
  }, [person, slug]);
  useEffect(load, [load]);

  if (line === undefined) return <Loading what="the phone line" />;
  if (line === null) return <Failed retry={load}>{problem ?? 'The phone line could not be read.'}</Failed>;
  if (line.inside) {
    return (
      <StatusLine tone="warn" still>
        {slug} is an inside role: it answers your team only, so it gets no phone line.
      </StatusLine>
    );
  }
  if (line.other_channel !== null) {
    return (
      <StatusLine tone="warn" still>
        {slug} answers on {line.other_channel}. Replacing it with a phone line is done at a terminal.
      </StatusLine>
    );
  }

  const company = line.carriers.find((one) => one.id === line.carrier);
  const needsCompany = line.carrier === null || line.carrier_keys_missing.length > 0 || changing;
  return (
    <>
      {line.number !== null ? (
        <StatusLine tone="ok" still>
          {slug} answers {line.number}
          {company ? ` with ${company.name}` : ''}.
        </StatusLine>
      ) : company && !needsCompany ? (
        <p>
          Phone company: <strong>{company.name}</strong>, keys saved.{' '}
          <Button variant="secondary" onClick={() => setChanging(true)}>
            Change
          </Button>
        </p>
      ) : null}
      {bought ? (
        <StatusLine tone="ok">
          {bought.how === 'bought'
            ? `Bought ${bought.number} for ${priceText(bought.monthly_price)}.`
            : `${bought.number} is now ${slug}'s number.`}
        </StatusLine>
      ) : null}
      {line.number === null && needsCompany ? <CarrierForm line={line} onSaved={load} /> : null}
      {line.channel_adapter !== null && line.channel_keys_missing.length > 0 ? (
        <section className="card" aria-label="Keys for calls">
          <h2>Keys for calls</h2>
          <AdapterKeyForm
            receptionist={slug}
            adapter={line.channel_adapter}
            command={`cardea settings wizard ${slug} channel`}
            onStored={load}
          />
        </section>
      ) : null}
      {line.number === null && !needsCompany ? (
        <NumberPicker
          line={line}
          onBought={(done) => {
            setBought(done);
            load();
          }}
        />
      ) : null}
      {line.number !== null ? <Restart line={line} /> : null}
    </>
  );
}

export function PhoneLine() {
  const { slug } = useSelection();
  return (
    <section aria-labelledby="screen-title" className="settings-screen">
      <h1 id="screen-title">{PHONE_LINE_TITLE}</h1>
      <nav className="actions" aria-label="Back">
        <Link href="/settings">Back to Settings</Link>
      </nav>
      {slug ? <PhoneLineSettings key={slug} slug={slug} /> : <EmptyState title="No receptionist selected" />}
    </section>
  );
}
