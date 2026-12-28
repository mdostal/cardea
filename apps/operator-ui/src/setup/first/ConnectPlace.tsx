// "Connect" (PANT-3527): after the first talk, what comes next, one thing at a time: a phone number, a calendar,
// another role copied from this one, and more knowledge. "Not now" shows the next one; nothing is pushed. After the
// last one setup is over: it says so, and offers the one thing left, switching answering on.
//
// PANT-3617: the four offers are listed above the one showing, and each is ticked only when the service says it is
// there (a phone number, a calendar, a second receptionist of the company, something it knows), so another browser
// ticks the same ones. "Not now" moves on and ticks nothing. Each page an offer opens carries `from=setup` and leads
// back here.
import { useEffect, useState } from 'react';
import { Link, useLocation } from 'wouter';
import { OperationError } from '../../api/client';
import type { SetupRoleKind } from '../../api/operations';
import { useConnections } from '../../app/connections';
import { useReceptionists } from '../../app/receptionists';
import { useSelection, useServices } from '../../app/services';
import { Button } from '../../components/Button';
import { CheckIcon } from '../../components/icons';
import { Mark } from '../../components/Mark';
import { StatusLine } from '../../components/StatusLine';
import { CustomizeParts } from '../../customize/CustomizeIt';
import { AnsweringHere } from '../../screens/Answering';
import { NOTHING_BOUGHT } from '../../screens/ChooseNumber';
import { KNOWLEDGE_PATH } from '../../screens/Knowledge';
import { readable } from '../../screens/PhoneLine';
import { PHONE_PATH, reconfigurePath } from '../../screens/Settings';
import { fromSetup } from '../paths';
import { viewOf } from '../view';
import { copyOf, ROLE_WORDS } from './draft';
import { NEXT_ONE, RECEPTIONIST_PATH, TALK_PATH, useFirst } from './state';

/** The way back to the voice talk, on Connect and its last page (PANT-3715, persona finding f114). */
/** What pressing Get a phone number does (PANT-3715): it shows numbers and prices, it buys nothing. */
export const NUMBER_FIRST = `Give it a number of its own, so people can call it. Getting one starts with looking, which is free: each number shows its price. ${NOTHING_BOUGHT}`;
export const TALK_AGAIN = 'Talk to it again by voice';

export const OFFERS = ['A phone number', 'A calendar', 'Another role', 'More knowledge'] as const;
const OTHER_KINDS: SetupRoleKind[] = ['sales', 'general-screener', 'internal-assistant'];

/** Whether an offer is there, as the service says, with a few words on what is there. */
export interface OfferDone {
  done: boolean;
  note: string;
}

const NOT_YET: OfferDone = { done: false, note: '' };

/** Each offer as the service has it, in the order of `OFFERS`; not yet for all of them while nothing is made. */
export function useOffersDone(slug: string): OfferDone[] {
  const { person } = useServices();
  const { list } = useReceptionists();
  const connections = useConnections(slug);
  const [phone, setPhone] = useState<OfferDone>(NOT_YET);
  useEffect(() => {
    let live = true;
    setPhone(NOT_YET);
    if (!slug) return;
    person.phoneLine(slug).then(
      (line) => {
        if (!live) return;
        if (line.inside) setPhone({ done: true, note: 'Not needed: it works for your team only.' });
        else if (line.number !== null) setPhone({ done: true, note: `${readable(line.number)} is connected.` });
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [person, slug]);
  if (!slug) return OFFERS.map(() => NOT_YET);
  const own = list?.find((one) => one.slug === slug);
  const company = own?.organisation.trim().toLowerCase() ?? '';
  const together = own ? (list ?? []).filter((one) => one.organisation.trim().toLowerCase() === company).length : 0;
  const calendar = connections?.has('booking') === true;
  const facts = connections?.facts ?? 0;
  return [
    phone,
    calendar ? { done: true, note: `${connections?.adapterLabel('booking') ?? 'A calendar'} is connected.` } : NOT_YET,
    together > 1 ? { done: true, note: `${together} receptionists answer for this company.` } : NOT_YET,
    facts > 0 ? { done: true, note: facts === 1 ? 'It knows one thing.' : `It knows ${facts} things.` } : NOT_YET,
  ];
}

export function ConnectPlace() {
  const { client } = useServices();
  const { state, change } = useFirst();
  const selected = useSelection().slug;
  const [, go] = useLocation();
  const [kind, setKind] = useState<SetupRoleKind>('sales');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // An offer picked from the list shows even when it is there already, to add another number or more knowledge.
  const [chosen, setChosen] = useState<number | null>(null);
  // The one made here; in another browser, the one chosen at the top, which the opened pages change too.
  const offers = useOffersDone(state.slug || selected || '');
  // The offer showing: the one "Not now" moved to, or the next one not there yet once it is.
  const pressed = Math.min(Math.max(state.next, 0), OFFERS.length);
  const open = offers.findIndex((offer, i) => i >= pressed && !offer.done);
  const at = chosen ?? (pressed >= OFFERS.length || open === -1 ? OFFERS.length : open);
  const done = at >= OFFERS.length;

  const copy = async () => {
    setBusy(true);
    try {
      const shown = await client.call('setup.chat.show', state.chat ? { chat_id: state.chat } : {});
      if (shown.kind !== 'done') return;
      const next = await copyOf(client, viewOf(shown.data, shown.untrusted), { kind });
      if (!next) return;
      change({ ...NEXT_ONE, chat: next.id });
      go(RECEPTIONIST_PATH);
    } catch (caught) {
      setError(caught instanceof OperationError ? caught.message : 'Cardea could not be reached. Try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section aria-labelledby="connect-title" className="first-place">
      <h2 id="connect-title">Connect</h2>
      {state.talked ? (
        <p className="small muted">
          Want to hear it once more? <Link href={TALK_PATH}>{TALK_AGAIN}</Link>.
        </p>
      ) : (
        <p className="small muted">
          Best after a first talk: <Link href={TALK_PATH}>talk to your receptionist by voice</Link>.
        </p>
      )}
      {error ? <StatusLine tone="bad">{error}</StatusLine> : null}
      {state.slug ? (
        <details className="card first-customize">
          <summary>
            <strong>Customize it</strong> <span className="small muted">Optional: its voice, manner and face</span>
          </summary>
          <CustomizeParts slug={state.slug} />
        </details>
      ) : null}
      <ol className="first-offers" aria-label="What you can connect">
        {OFFERS.map((title, i) => (
          <li key={title} data-done={offers[i]?.done ? 'true' : undefined}>
            <button
              type="button"
              className="first-offer-pick"
              aria-current={i === at ? 'step' : undefined}
              onClick={() => {
                setChosen(i);
                change({ next: i });
              }}
            >
              <span className="first-step" aria-hidden="true">
                {offers[i]?.done ? <CheckIcon /> : i + 1}
              </span>
              <span>
                {title}
                <span className="visually-hidden">{offers[i]?.done ? ', done' : ', not done yet'}</span>
              </span>
            </button>
            {offers[i]?.note ? <span className="small muted">{offers[i]?.note}</span> : null}
          </li>
        ))}
      </ol>
      {done ? (
        <>
          <p className="setup-done first-ready" role="status">
            <span aria-hidden="true">
              <Mark />
            </span>
            <strong>{state.slug ? 'Your receptionist is ready.' : 'That is everything.'}</strong>
          </p>
          {state.slug ? <AnsweringHere slug={state.slug} /> : null}
          <div className="first-actions">
            <Link href="/home" className="btn btn-primary">
              Go to Home
            </Link>
            <Link href={TALK_PATH} className="btn btn-secondary">
              {TALK_AGAIN}
            </Link>
            <Button
              variant="quiet"
              onClick={() => {
                setChosen(null);
                change({ next: 0 });
              }}
            >
              Look at the four offers again
            </Button>
          </div>
        </>
      ) : (
        <div className="card first-offer" aria-live="polite">
          <p className="small muted">
            {at + 1} of {OFFERS.length}
          </p>
          <h3>{OFFERS[at]}</h3>
          {at === 0 ? (
            <>
              <p>{NUMBER_FIRST}</p>
              <Link href={fromSetup(PHONE_PATH)} className="btn btn-primary">
                Get a phone number
              </Link>
            </>
          ) : at === 1 ? (
            <>
              <p>
                Cal.com, Calendly or Google Calendar: it sees when you are free, offers those times and books the call.
              </p>
              <Link href={fromSetup(reconfigurePath('booking'))} className="btn btn-primary">
                Connect a calendar
              </Link>
            </>
          ) : at === 2 ? (
            <>
              <p>Another job, copied from this one: the same company and the same assistant, ready to change.</p>
              <label>
                Which job
                <select
                  className="field"
                  value={kind}
                  onChange={(event) => setKind(event.target.value as SetupRoleKind)}
                >
                  {OTHER_KINDS.map((one) => (
                    <option key={one} value={one}>
                      {ROLE_WORDS[one]}
                    </option>
                  ))}
                </select>
              </label>
              <Button disabled={busy} onClick={() => void copy()}>
                Copy it for {ROLE_WORDS[kind].toLowerCase()}
              </Button>
            </>
          ) : (
            <>
              <p>Add pages, files or answers it does not have yet, and see what it already knows.</p>
              <Link href={fromSetup(KNOWLEDGE_PATH)} className="btn btn-primary">
                Add knowledge
              </Link>
            </>
          )}
          <Button
            variant="quiet"
            onClick={() => {
              setChosen(null);
              change({ next: at + 1 });
            }}
          >
            {at === OFFERS.length - 1 ? 'Finish' : 'Not now'}
          </Button>
        </div>
      )}
    </section>
  );
}
