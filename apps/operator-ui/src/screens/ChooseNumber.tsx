// Choosing a phone number (PANT-3544): the search opens near the company and says why, offers only the ways to look
// that this phone company has, and shows places nearby when one has nothing. Several numbers can be picked; each is
// bought in a step of its own, after its price was shown. A number somebody else took says so and the list comes
// back; nothing is bought again by itself. Text from the phone company is rendered as text.
import { type FormEvent, useEffect, useRef, useState } from 'react';
import { OperationError } from '../api/client';
import type { PhoneAsk, PhoneMinute, PhoneNearby, PhoneNumbers, PhoneOffer, PhoneLine as State } from '../api/person';
import { useServices } from '../app/services';
import { Button } from '../components/Button';
import { StatusLine } from '../components/StatusLine';
import { useStep } from './step';

export const LOOK_FOR_NUMBERS = 'Show numbers';
export const SHOW_MORE = 'Show more';
export const PICK_ANOTHER = 'Pick another one too';

const NEEDS: Readonly<Record<NonNullable<PhoneOffer['needs']>, string>> = {
  address: 'Needs an address before you can use it.',
  address_in_country: 'Needs an address in its country before you can use it.',
  address_in_town: 'Needs an address in its town before you can use it.',
  address_abroad: 'Needs an address outside its country before you can use it.',
  papers: 'Needs identity or business papers before you can use it.',
  terms: 'You have to accept the phone company’s terms for it first.',
};

/** Phone companies write 0.50000; two decimals stay, and more only when they say something. */
const amountOf = ({ amount, currency }: NonNullable<PhoneOffer['price']>) =>
  `${amount.replace(/(\.\d\d\d*?)0+$/, '$1')} ${currency}`;

export function priceOf(offer: PhoneOffer, onRequest = false): string {
  const once = offer.one_off ? `, plus ${amountOf(offer.one_off)} once` : '';
  if (offer.price === null) return `${onRequest ? 'price on request' : 'price shown by the phone company'}${once}`;
  return `${amountOf(offer.price)} a month${once}`;
}
/** Said beside the numbers and above Buy (PANT-3715, persona finding f14). */
export const NOTHING_BOUGHT = 'Nothing is bought until you press Buy.';

/** A dollar figure as people read it: cents from ten cents up, otherwise to a hundredth of a cent. */
const dollars = (amount: string) => {
  const value = Number(amount);
  return value >= 0.1 ? `$${value.toFixed(2)}` : `$${value.toFixed(4).replace(/0+$/, '')}`;
};

/** What a minute of call costs on this company, in one line; empty when Cardea has no price for it. */
export function minuteOf(minute: PhoneMinute | null | undefined): string {
  if (!minute) return '';
  const calls = `Calls about ${dollars(minute.calls)} a minute to ${minute.company}`;
  if (minute.speech_included) return `${calls}, speech included.`;
  if (minute.speech) {
    return `${calls}, plus about ${dollars(minute.speech.amount)} a minute to ${minute.speech.by} for speech.`;
  }
  return `${calls}, plus your speech service.`;
}

const usesOf = ({ calls, texts }: PhoneOffer) =>
  texts === null
    ? calls
      ? 'Calls work. The company does not say if texts do.'
      : ''
    : texts
      ? 'Calls and texts work.'
      : 'Calls work, texts do not.';
const placeOf = ({ area_code, town, region }: PhoneNearby) =>
  [area_code, [town, region].filter(Boolean).join(', ')].filter(Boolean).join(' · ');

/** What the form holds; an empty box is not asked. */
interface Boxes {
  country: string;
  area: string;
  town: string;
  region: string;
  digits: string;
  tollFree: boolean;
}
const boxesOf = (asked: PhoneNumbers['asked'], digits: string): Boxes => ({
  country: asked.country,
  area: asked.area_code ?? '',
  town: asked.town ?? '',
  region: asked.region ?? '',
  digits,
  tollFree: asked.toll_free,
});

/** Why the search starts where it does. */
function whyHere({ near, asked }: PhoneNumbers): string | null {
  if (near === null) return null;
  const office = near.town === null ? '' : `near your office in ${near.town}`;
  if (asked.area_code !== null) {
    return `Starts at ${asked.area_code}, the area code of your own phone number${office && `, ${office}`}.`;
  }
  if (asked.town !== null || asked.region !== null) return `Starts ${office || `in your state, ${asked.region}`}.`;
  if (near.from !== null) return 'Starts in your country.';
  return 'Cardea does not know your address or phone number yet, so this is the whole country.';
}

function Offer({
  offer,
  onRequest,
  minute,
  picked,
  disabled,
  pick,
}: {
  offer: PhoneOffer;
  onRequest: boolean;
  minute: string;
  picked: boolean;
  disabled: boolean;
  pick(): void;
}) {
  return (
    <li>
      <span className="connection-text">
        <strong className="number-written">{offer.written}</strong>
        <span className="small">{[offer.place, priceOf(offer, onRequest)].filter(Boolean).join(', ')}</span>
        {minute ? <span className="small">{minute}</span> : null}
        <span className="small muted">{usesOf(offer)}</span>
        {offer.needs ? <span className="small number-needs">{NEEDS[offer.needs]}</span> : null}
      </span>
      <Button
        variant="secondary"
        disabled={disabled}
        aria-label={`${picked ? 'Take off' : 'Choose'} ${offer.written}`}
        onClick={pick}
      >
        {picked ? 'Take off' : 'Choose'}
      </Button>
    </li>
  );
}

/** `onLine` gets the line once, after the last purchase, with every number that was bought or taken. */
export function Numbers({
  slug,
  line,
  onLine,
}: {
  slug: string;
  line: State;
  onLine(line: State, numbers: string[]): void;
}) {
  const { person } = useServices();
  const [found, setFound] = useState<PhoneNumbers | null>(null);
  const [boxes, setBoxes] = useState<Boxes>({
    country: 'US',
    area: '',
    town: '',
    region: '',
    digits: '',
    tollFree: false,
  });
  const [picked, setPicked] = useState<PhoneOffer[]>([]);
  const [confirming, setConfirming] = useState(false);
  const [bought, setBought] = useState<{ line: State; numbers: PhoneOffer[] } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const { busy, problem, run } = useStep();
  const company = line.company ?? 'The phone company';

  const look = async (ask: PhoneAsk, digits: string) => {
    const now = await person.phoneNumbers(slug, ask);
    setFound(now);
    setBoxes(boxesOf(now.asked, digits));
  };
  const askOf = (asked: PhoneNumbers['asked']): PhoneAsk => ({
    country: asked.country,
    ...(asked.area_code === null ? {} : { area_code: asked.area_code }),
    ...(asked.town === null ? {} : { town: asked.town }),
    ...(asked.region === null ? {} : { region: asked.region }),
    ...(asked.contains === null ? {} : { contains: asked.contains }),
    ...(asked.toll_free ? { toll_free: true } : {}),
  });

  // Looking costs nothing, so the page opens on the numbers near the company.
  const opened = useRef(false);
  useEffect(() => {
    if (opened.current) return;
    opened.current = true;
    void run(() => look({}, ''));
  });

  // The ways to look are known for the country that was searched last.
  const can = found !== null && found.asked.country === boxes.country.toUpperCase() ? found.filters : null;
  const search = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const { country, area, town, region, digits, tollFree } = boxes;
    const local = !(can?.toll_free && tollFree);
    const ask: PhoneAsk = { country };
    if (can?.area_code && local && area.trim()) ask.area_code = area.trim();
    if (can?.town && local && town.trim()) ask.town = town.trim();
    if (can?.region && local && region.trim()) ask.region = region.trim();
    if (can?.contains && digits.trim()) ask.contains = digits.trim();
    if (!local) ask.toll_free = true;
    setNotice(null);
    void run(() => look(ask, digits.trim()));
  };
  const goTo = (place: PhoneNearby) => {
    if (found === null) return;
    const { contains } = found.asked;
    void run(() =>
      look(
        {
          country: found.asked.country,
          // An area code says where already; its town may be written another way there.
          ...(place.area_code !== null
            ? { area_code: place.area_code }
            : place.town === null
              ? {}
              : { town: place.town }),
          ...(contains === null ? {} : { contains }),
        },
        boxes.digits,
      ),
    );
  };
  const showMore = () =>
    run(async () => {
      if (found === null || found.more === null) return;
      const next = await person.phoneNumbers(slug, { ...askOf(found.asked), more: found.more });
      const known = new Set(found.offers.map((one) => one.number));
      setFound({
        ...next,
        near: found.near,
        offers: [...found.offers, ...next.offers.filter((o) => !known.has(o.number))],
      });
    });

  const drop = (offer: PhoneOffer) => {
    const rest = picked.filter((one) => one.number !== offer.number);
    setPicked(rest);
    return rest;
  };
  const buy = (offer: PhoneOffer) =>
    run(async () => {
      setNotice(null);
      let now: State;
      try {
        now = await person.buyPhoneNumber(slug, offer.number);
      } catch (error) {
        if (!(error instanceof OperationError) || error.code !== 'gone') throw error;
        drop(offer);
        setConfirming(false);
        setNotice(`${offer.written}: ${error.message}`);
        if (found !== null) await look(askOf(found.asked), boxes.digits);
        return;
      }
      const numbers = [...(bought?.numbers ?? []), offer];
      const rest = drop(offer);
      setFound((list) => list && { ...list, offers: list.offers.filter((one) => one.number !== offer.number) });
      setBought({ line: now, numbers });
      if (rest.length > 0) return;
      onLine(
        now,
        numbers.map((one) => one.number),
      );
    });
  const finish = () => {
    if (bought !== null) {
      onLine(
        bought.line,
        bought.numbers.map((one) => one.number),
      );
    }
  };

  const buying = confirming ? picked[0] : undefined;
  const confirm = useRef<HTMLHeadingElement>(null);
  const asking = buying?.number;
  useEffect(() => {
    if (asking !== undefined) confirm.current?.focus();
  }, [asking]);
  const count = (bought?.numbers.length ?? 0) + picked.length;
  const why = found && whyHere(found);
  const keys = found?.asked.contains;
  const set = (over: Partial<Boxes>) => setBoxes((now) => ({ ...now, ...over }));
  const local = !(can?.toll_free && boxes.tollFree);

  return (
    <section className="card" aria-labelledby="phone-number">
      <h2 id="phone-number">2. Your number</h2>
      <p>
        {line.company ? `${line.company} is connected. ` : ''}Looking is free. Each number shows its price.{' '}
        {NOTHING_BOUGHT}
      </p>
      {bought && bought.numbers.length > 0 ? (
        <StatusLine tone="ok">{`Yours now: ${bought.numbers.map((one) => one.written).join(', ')}.`}</StatusLine>
      ) : null}
      {notice ? <StatusLine tone="warn">{notice}</StatusLine> : null}
      {buying === undefined ? (
        <form className="phone-look" onSubmit={search}>
          {can?.toll_free ? (
            <fieldset disabled={busy}>
              <legend className="small">Kind of number</legend>
              <label className="number-turn">
                <input type="radio" name="kind" checked={!boxes.tollFree} onChange={() => set({ tollFree: false })} />
                <span>Local</span>
              </label>
              <label className="number-turn">
                <input type="radio" name="kind" checked={boxes.tollFree} onChange={() => set({ tollFree: true })} />
                <span>Toll free (callers pay nothing, you pay more)</span>
              </label>
            </fieldset>
          ) : null}
          <div className="phone-boxes">
            <label>
              <span className="small">Country (two letters)</span>
              <input
                className="field"
                value={boxes.country}
                onChange={(e) => set({ country: e.target.value })}
                maxLength={2}
                pattern="[A-Za-z]{2}"
                required
              />
            </label>
            {can?.area_code && local ? (
              <label>
                <span className="small">Area code</span>
                <input
                  className="field"
                  value={boxes.area}
                  onChange={(e) => set({ area: e.target.value })}
                  inputMode="numeric"
                  pattern="[0-9]{2,5}"
                />
              </label>
            ) : null}
            {can?.town && local ? (
              <label>
                <span className="small">Town</span>
                <input
                  className="field"
                  value={boxes.town}
                  onChange={(e) => set({ town: e.target.value })}
                  maxLength={60}
                />
              </label>
            ) : null}
            {can?.region && local ? (
              <label>
                <span className="small">State or province</span>
                <input
                  className="field"
                  value={boxes.region}
                  onChange={(e) => set({ region: e.target.value })}
                  maxLength={40}
                  placeholder="For example: IL"
                  required={can.town_needs_region && boxes.town.trim() !== ''}
                />
              </label>
            ) : null}
            {can?.contains ? (
              <label>
                <span className="small">Digits or a word in it</span>
                <input
                  className="field"
                  value={boxes.digits}
                  onChange={(e) => set({ digits: e.target.value })}
                  maxLength={15}
                  pattern="[0-9A-Za-z .()\-]*"
                />
              </label>
            ) : null}
          </div>
          <p className="small muted">
            {can === null && found !== null
              ? 'Show the numbers of this country first. Then you can narrow them down.'
              : 'Leave a box empty when it does not matter.'}
          </p>
          <Button type="submit" disabled={busy}>
            {busy ? 'Looking...' : LOOK_FOR_NUMBERS}
          </Button>
        </form>
      ) : null}
      {problem ? <StatusLine tone="bad">{problem}</StatusLine> : null}
      {found?.trial ? (
        <StatusLine tone="warn" still>
          This is a trial account. Callers hear a trial notice first, and only numbers you verified there can be rung.
        </StatusLine>
      ) : null}
      {found && buying === undefined && found.owned.length > 0 && bought === null ? (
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
                  onClick={() => run(async () => onLine(await person.takePhoneNumber(slug, number), [number]))}
                >
                  Use this one
                </Button>
              </li>
            ))}
          </ul>
        </>
      ) : null}
      {found && buying === undefined ? (
        <>
          <h3>Numbers you can buy</h3>
          {why ? <p>{why} You can change that above.</p> : null}
          {keys && boxes.digits && keys !== boxes.digits ? (
            <p className="small">{`${boxes.digits} is ${keys} on the phone keys.`}</p>
          ) : null}
          {found.offers.length > 0 ? (
            <ul className="connections number-offers" aria-label="Numbers you can buy">
              {found.offers.map((offer) => {
                const isPicked = picked.some((one) => one.number === offer.number);
                return (
                  <Offer
                    key={offer.number}
                    offer={offer}
                    onRequest={found.prices_on_request}
                    minute={minuteOf(found.minute)}
                    picked={isPicked}
                    disabled={busy}
                    pick={() => {
                      if (isPicked) {
                        drop(offer);
                        return;
                      }
                      setPicked([...picked, offer]);
                      setConfirming(true);
                    }}
                  />
                );
              })}
            </ul>
          ) : found.more !== null ? (
            <p role="status">None so far. The phone company has more numbers to look through.</p>
          ) : (
            <p role="status">
              {found.nearby.length > 0
                ? 'The phone company has none there now. It does have some near it:'
                : 'The phone company has none there now. Try another place, or empty a box.'}
            </p>
          )}
          {found.nearby.length > 0 ? (
            <ul className="number-nearby" aria-label="Places nearby that have numbers">
              {found.nearby.map((place) => (
                <li key={placeOf(place)}>
                  <Button variant="secondary" disabled={busy} onClick={() => goTo(place)}>
                    {placeOf(place)}
                  </Button>
                </li>
              ))}
            </ul>
          ) : null}
          <div className="actions">
            {found.more !== null ? (
              <Button variant="secondary" disabled={busy} onClick={() => void showMore()}>
                {busy ? 'Looking...' : SHOW_MORE}
              </Button>
            ) : null}
            {picked.length > 0 ? (
              <Button disabled={busy} onClick={() => setConfirming(true)}>
                {`Go on with ${picked.length} picked`}
              </Button>
            ) : bought !== null ? (
              <Button disabled={busy} onClick={finish}>
                That is all, go on
              </Button>
            ) : null}
          </div>
        </>
      ) : null}
      {buying ? (
        <section className="phone-buy" aria-label="Confirm the purchase">
          {count > 1 ? (
            <p className="small muted">{`Number ${count - picked.length + 1} of ${count}. Each one is bought on its own.`}</p>
          ) : null}
          <h3 ref={confirm} tabIndex={-1}>
            Buy {buying.written}?
          </h3>
          {buying.place ? <p>{buying.place}</p> : null}
          <p>
            {buying.price === null
              ? `${company} charges for it every month until you cancel it there. It did not tell Cardea the price: check it there first.`
              : `${company} charges ${priceOf(buying)} until you cancel it there.`}{' '}
            {minuteOf(found?.minute) || 'Calls cost extra, by the minute.'} {NOTHING_BOUGHT}
          </p>
          {buying.needs ? (
            <StatusLine tone="warn" still>
              {NEEDS[buying.needs]}
            </StatusLine>
          ) : null}
          <div className="actions">
            <Button disabled={busy} onClick={() => void buy(buying)}>
              {busy ? 'Buying...' : `Buy ${buying.written}`}
            </Button>
            <Button variant="secondary" disabled={busy} onClick={() => setConfirming(false)}>
              {PICK_ANOTHER}
            </Button>
            <Button
              variant="secondary"
              disabled={busy}
              onClick={() => {
                if (drop(buying).length > 0) return;
                setConfirming(false);
              }}
            >
              Not this one
            </Button>
          </div>
        </section>
      ) : null}
    </section>
  );
}
