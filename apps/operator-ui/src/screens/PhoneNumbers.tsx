// Phone numbers (PANT-3521): every number of the install, who answers each and whether calls arrive, and getting
// another one. Getting a number is the same steps as the Phone line page (company, keys, look, confirm the price),
// then who answers it. A company that is connected already is offered again; its keys stay on the server.
// Only a signed-in person changes a number here, through the person client. Labels and names are operator text and
// are shown as plain text.
import { type FormEvent, useCallback, useEffect, useId, useState } from 'react';
import { Link } from 'wouter';
import { OperationError } from '../api/client';
import { type PhoneEntry, type RolePairing, untrustedAt } from '../api/operations';
import type { PhoneAnswer, PhoneLine } from '../api/person';
import { useSelection, useServices } from '../app/services';
import { Button } from '../components/Button';
import { Failed, Loading } from '../components/Loading';
import { StatusLine } from '../components/StatusLine';
import { SETUP_HELPER } from '../setup/setup-helper';
import { Numbers } from './ChooseNumber';
import { Company, Restart } from './PhoneLine';
import { useStep } from './step';

export const NUMBERS_PATH = '/numbers';
export const NUMBERS_TITLE = 'Phone numbers';
export const GET_A_NUMBER = 'Get a number';
export const STILL_CHARGED = 'The phone company keeps charging for it until you cancel the number there.';

type Entry = PhoneEntry & { label: string };

interface Install {
  numbers: Entry[];
  roles: RolePairing[];
  /** What a receptionist is called, by slug. */
  name(slug: string): string;
  /** What an assistant is called; one shares its slug with its receptionist. */
  who(slug: string): string;
  /** The phone line of each receptionist for people outside. */
  lines: ReadonlyMap<string, PhoneLine>;
}

const titleOf = (company: string) => {
  const id = company.replace(/^numbers\./, '');
  return id === 'sip-trunk' ? 'SIP trunk' : id.charAt(0).toUpperCase() + id.slice(1);
};
const assistantsOf = (role: RolePairing | undefined) =>
  role === undefined ? [] : [...new Set([role.default_assistant, ...role.allowed])];
const when = (at: string) => new Date(at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

/** On Home while the install has no number. */
export function PhoneCard() {
  const { client } = useServices();
  const [none, setNone] = useState(false);
  useEffect(() => {
    let live = true;
    client.call('numbers.list', {}).then(
      (result) => live && setNone(result.kind === 'done' && result.data.numbers.length === 0),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [client]);
  if (!none) return null;
  return (
    <section className="card" aria-labelledby="home-number">
      <h2 id="home-number">No phone number yet</h2>
      <p>Get a number people can call. You choose who answers it.</p>
      <Link href={NUMBERS_PATH} className="btn btn-secondary">
        {GET_A_NUMBER}
      </Link>
    </section>
  );
}

/** Who answers a number: the receptionist, then its assistants. The parent makes it anew for another number. */
function WhoAnswers({
  entry,
  install,
  submit,
  cancel,
  save,
}: {
  entry: Entry;
  install: Install;
  submit: string;
  cancel?: (() => void) | undefined;
  save(answer: PhoneAnswer): Promise<void>;
}) {
  const id = useId();
  const outside = install.roles.filter((role) => role.audience === 'outside');
  const [to, setTo] = useState(entry.receptionist);
  const [assistant, setAssistant] = useState(entry.assistant);
  const [turns, setTurns] = useState(entry.allowed.filter((one) => one !== entry.assistant));
  const { busy, problem, run } = useStep();
  const role = outside.find((one) => one.role === to);
  const choices = assistantsOf(role);
  const moves = to !== entry.receptionist;
  const choose = (next: string) => {
    setTo(next);
    const there = outside.find((one) => one.role === next);
    const stays = next === entry.receptionist;
    setAssistant(stays ? entry.assistant : (there?.default_assistant ?? next));
    setTurns(stays ? entry.allowed.filter((one) => one !== entry.assistant) : []);
  };
  const send = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const label = String(new FormData(event.currentTarget).get('label') ?? '').trim();
    const others = role?.pick === 'mix' ? turns.filter((one) => one !== assistant && choices.includes(one)) : [];
    void run(() => save({ receptionist: to, assistant, others, label }));
  };
  return (
    <form className="number-form" onSubmit={send}>
      <label htmlFor={`${id}-to`}>Receptionist</label>
      <select id={`${id}-to`} className="field" value={to} disabled={busy} onChange={(e) => choose(e.target.value)}>
        {outside.map((one) => (
          <option key={one.role} value={one.role}>
            {install.name(one.role)}
          </option>
        ))}
      </select>
      <label htmlFor={`${id}-who`}>Assistant who answers</label>
      <select
        id={`${id}-who`}
        className="field"
        value={assistant}
        disabled={busy}
        onChange={(e) => setAssistant(e.target.value)}
      >
        {choices.map((one) => (
          <option key={one} value={one}>
            {install.who(one)}
          </option>
        ))}
      </select>
      {role?.pick === 'mix' && choices.length > 1 ? (
        <fieldset disabled={busy}>
          <legend>Others who take turns on this number</legend>
          {choices
            .filter((one) => one !== assistant)
            .map((one) => (
              <label key={one} className="number-turn">
                <input
                  type="checkbox"
                  checked={turns.includes(one)}
                  onChange={(e) =>
                    setTurns(e.target.checked ? [...turns, one] : turns.filter((other) => other !== one))
                  }
                />
                <span>{install.who(one)}</span>
              </label>
            ))}
        </fieldset>
      ) : null}
      <label htmlFor={`${id}-label`}>Label (only you see it)</label>
      <input
        id={`${id}-label`}
        className="field"
        name="label"
        defaultValue={entry.label}
        maxLength={60}
        placeholder="For example: Sales"
        disabled={busy}
      />
      {install.roles.some((one) => one.audience === 'inside') ? (
        <p className="small muted">
          A receptionist for your team only is not in the list: anybody can call a phone number.
        </p>
      ) : null}
      {moves ? (
        <StatusLine tone="info">
          {`From then on ${install.name(to)} answers every call to ${entry.number}, not ${install.name(entry.receptionist)}.`}
        </StatusLine>
      ) : null}
      {problem ? <StatusLine tone="bad">{problem}</StatusLine> : null}
      <div className="actions">
        <Button type="submit" disabled={busy || role === undefined}>
          {busy ? 'Saving...' : moves ? `Move it to ${install.name(to)}` : submit}
        </Button>
        {cancel ? (
          <Button variant="secondary" disabled={busy} onClick={cancel}>
            Cancel
          </Button>
        ) : null}
      </div>
    </form>
  );
}

function NumberCard({ entry, install, changed }: { entry: Entry; install: Install; changed(): Promise<void> }) {
  const { person } = useServices();
  const [open, setOpen] = useState<'edit' | 'go' | null>(null);
  const { busy, problem, run } = useStep();
  const id = useId();
  const others = entry.allowed.filter((one) => one !== entry.assistant);
  const act = (step: () => Promise<void>) =>
    run(async () => {
      await step();
      setOpen(null);
      await changed();
    });
  const typed = entry.company === 'numbers.sip-trunk';
  return (
    <li className="card number-card" aria-labelledby={`${id}-number`}>
      <div className="card-h">
        <h2 id={`${id}-number`}>{entry.number}</h2>
        {entry.label ? <span className="muted">{entry.label}</span> : null}
      </div>
      <dl>
        <div>
          <dt>Receptionist</dt>
          <dd>{install.name(entry.receptionist)}</dd>
        </div>
        <div>
          <dt>Assistant</dt>
          <dd>
            {install.who(entry.assistant)}
            {others.length > 0 ? `, taking turns with ${others.map(install.who).join(', ')}` : ''}
          </dd>
        </div>
        <div>
          <dt>Phone company</dt>
          <dd>{titleOf(entry.company)}</dd>
        </div>
        <div>
          <dt>Last call</dt>
          <dd>{entry.last_call_at === null ? 'None yet' : when(entry.last_call_at)}</dd>
        </div>
      </dl>
      {entry.state === 'live' ? (
        <StatusLine tone="ok" still>
          Live. Calls arrive.
        </StatusLine>
      ) : entry.state === 'needs_start' ? (
        <StatusLine tone="warn" still>
          Calls arrive after Cardea has restarted.
        </StatusLine>
      ) : (
        <StatusLine tone="bad" still>{`Calls do not arrive: ${entry.problem}`}</StatusLine>
      )}
      {problem ? <StatusLine tone="bad">{problem}</StatusLine> : null}
      {open === 'edit' ? (
        <WhoAnswers
          entry={entry}
          install={install}
          submit="Save"
          cancel={() => setOpen(null)}
          save={async (answer) => {
            await person.answerPhoneNumber(entry.receptionist, entry.number, answer);
            setOpen(null);
            await changed();
          }}
        />
      ) : open === 'go' ? (
        <section className="phone-buy" aria-label={`Let ${entry.number} go`}>
          <h3>Let {entry.number} go?</h3>
          <p>Cardea answers it no more. {STILL_CHARGED} You can take it back here while you still have it there.</p>
          <div className="actions">
            <Button
              variant="danger"
              disabled={busy}
              onClick={() => act(() => person.letPhoneNumberGo(entry.receptionist, entry.number))}
            >
              {busy ? 'Letting it go...' : 'Let it go'}
            </Button>
            <Button variant="secondary" disabled={busy} onClick={() => setOpen(null)}>
              Keep it
            </Button>
          </div>
        </section>
      ) : (
        <>
          {entry.state === 'live' ? (
            <div className="number-call">
              <a className="btn btn-primary" href={`tel:${entry.number}`}>
                Call it now
              </a>
              <p className="small muted">
                {`${install.who(entry.assistant)} greets you, says it is an automated assistant when asked, and asks what the call is about. Say you want to leave a message, then look for it under Conversations. If nobody answers, switch answering on under Settings.`}
              </p>
            </div>
          ) : null}
          <div className="actions">
            {entry.state === 'problem' && !typed ? (
              <Button
                disabled={busy}
                onClick={() => act(() => person.reconnectPhoneNumber(entry.receptionist, entry.number))}
              >
                {busy ? 'Trying...' : 'Try again'}
              </Button>
            ) : null}
            <Button
              variant="secondary"
              disabled={busy}
              aria-label={`Change who answers: ${entry.number}`}
              onClick={() => setOpen('edit')}
            >
              Change who answers
            </Button>
            <Button
              variant="quiet"
              disabled={busy}
              aria-label={`Let it go: ${entry.number}`}
              onClick={() => setOpen('go')}
            >
              Let it go
            </Button>
          </div>
        </>
      )}
    </li>
  );
}

/** The steps from no number to one that somebody answers. */
function GetNumber({ install, changed, done }: { install: Install; changed(): Promise<void>; done(): void }) {
  const { person } = useServices();
  const outside = [...install.lines];
  const connected = outside.filter(([, line]) => line.connected);
  // The receptionist chosen at the top of the page first.
  const { slug: chosen } = useSelection();
  const unconnected = outside.filter(([, line]) => !line.connected && line.number === null);
  const free = unconnected.find(([slug]) => slug === chosen) ?? unconnected[0];
  const [holder, setHolder] = useState(connected.length === 0 ? free?.[0] : undefined);
  const [given, setGiven] = useState<PhoneLine | null>(null);
  // Every number just got, in turn: who answers the first one is asked now.
  const [[got, ...waiting], setGot] = useState<string[]>([]);
  const line = given ?? (holder === undefined ? undefined : install.lines.get(holder));
  const entry = install.numbers.find((one) => one.number === got);

  if (got !== undefined) {
    if (entry === undefined || holder === undefined) return <Loading what="your number" />;
    return (
      <section className="card" aria-labelledby="number-who">
        <h2 id="number-who">3. Who answers {entry.number}?</h2>
        <p>The number is yours. You can change this at any time.</p>
        {waiting.length > 0 ? <p className="small muted">{`After this one: ${waiting.join(', ')}.`}</p> : null}
        <WhoAnswers
          key={entry.number}
          entry={entry}
          install={install}
          submit="Save"
          save={async (answer) => {
            await person.answerPhoneNumber(entry.receptionist, entry.number, answer);
            await changed();
            if (waiting.length > 0) setGot(waiting);
            else done();
          }}
        />
      </section>
    );
  }
  if (holder === undefined || line === undefined) {
    return (
      <section className="card" aria-labelledby="number-company">
        <h2 id="number-company">1. Your phone company</h2>
        <p>
          {connected.length > 0
            ? 'You are connected already, so no keys are needed again.'
            : 'Your receptionists get their calls another way. Change that under Settings to connect a phone company here.'}
        </p>
        <ul className="connections">
          {connected.map(([slug, one]) => (
            <li key={slug}>
              <span className="connection-text">
                <strong>{one.company}</strong>
                <span className="small muted">Connected for {install.name(slug)}</span>
              </span>
              <Button
                aria-label={`Use it: ${one.company}, connected for ${install.name(slug)}`}
                onClick={() => setHolder(slug)}
              >
                Use it
              </Button>
            </li>
          ))}
          {free ? (
            <li>
              <span className="connection-text">
                <strong>Another phone company or account</strong>
                <span className="small muted">You need its keys. It is connected for {install.name(free[0])}.</span>
              </span>
              <Button variant="secondary" onClick={() => setHolder(free[0])}>
                Connect
              </Button>
            </li>
          ) : null}
        </ul>
      </section>
    );
  }
  const next = async (now: PhoneLine, numbers = now.number === null ? [] : [now.number]) => {
    setGiven(now);
    if (numbers.length === 0) return;
    await changed();
    setGot(numbers);
  };
  const props = {
    slug: holder,
    line: { ...line, number: null },
    onLine: (now: PhoneLine, numbers?: string[]) => void next(now, numbers),
  };
  return line.connected ? <Numbers {...props} /> : <Company {...props} />;
}

export function PhoneNumbersScreen() {
  const { client, person } = useServices();
  const [install, setInstall] = useState<Install | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [getting, setGetting] = useState(false);

  const load = useCallback(async () => {
    setFailed(null);
    try {
      const [numbers, roles, assistants, receptionists] = await Promise.all([
        client.call('numbers.list', {}),
        client.call('roles.show', {}),
        client.call('assistants.list', {}),
        client.call('receptionist.list', {}),
      ]);
      if (
        numbers.kind !== 'done' ||
        roles.kind !== 'done' ||
        assistants.kind !== 'done' ||
        receptionists.kind !== 'done'
      ) {
        throw new Error('not read');
      }
      const names = new Map(
        receptionists.data.receptionists.map((one, index) => [
          one.slug,
          untrustedAt(receptionists.untrusted, `receptionists[${index}].brand`)?.text || one.slug,
        ]),
      );
      const people = new Map(
        assistants.data.assistants.map((one, index) => [
          one.slug,
          untrustedAt(assistants.untrusted, `assistants[${index}].name`)?.text || one.slug,
        ]),
      );
      const pairings = roles.data.roles.filter((one) => one.role !== SETUP_HELPER);
      const outside = pairings.filter((one) => one.audience === 'outside');
      const lines = await Promise.all(outside.map(async ({ role }) => [role, await person.phoneLine(role)] as const));
      setInstall({
        numbers: numbers.data.numbers.map((one, index) => ({
          ...one,
          label: untrustedAt(numbers.untrusted, `numbers[${index}].label`)?.text ?? '',
        })),
        roles: pairings,
        name: (slug) => names.get(slug) ?? slug,
        who: (slug) => people.get(slug) ?? slug,
        lines: new Map(lines),
      });
    } catch (error) {
      setFailed(error instanceof OperationError ? error.message : 'Your phone numbers could not be read.');
    }
  }, [client, person]);
  useEffect(() => {
    void load();
  }, [load]);

  if (install === null) {
    return (
      <section aria-labelledby="screen-title">
        <h1 id="screen-title">{NUMBERS_TITLE}</h1>
        {failed ? <Failed retry={() => void load()}>{failed}</Failed> : <Loading what="your phone numbers" />}
      </section>
    );
  }
  const { numbers, lines } = install;
  const waiting = numbers.find((one) => one.state === 'needs_start');
  const waitingLine = waiting && lines.get(waiting.receptionist);
  return (
    <section aria-labelledby="screen-title" className="phone-line">
      <h1 id="screen-title">{NUMBERS_TITLE}</h1>
      <p>
        {numbers.length === 0
          ? 'You have no phone number yet. Get one, choose who answers it, and people can call.'
          : 'The numbers people can call, and who answers each.'}
      </p>
      {failed ? <Failed retry={() => void load()}>{failed}</Failed> : null}
      {lines.size === 0 ? (
        <StatusLine tone="info" still>
          Your receptionists work for your team only, so none of them can have a phone number: anybody can call one.
          Make a receptionist for people outside first.
        </StatusLine>
      ) : getting ? (
        <>
          <GetNumber install={install} changed={load} done={() => setGetting(false)} />
          <Button variant="secondary" onClick={() => setGetting(false)}>
            Back to your numbers
          </Button>
        </>
      ) : (
        <Button className="number-get" onClick={() => setGetting(true)}>
          {GET_A_NUMBER}
        </Button>
      )}
      {!getting && waiting && waitingLine?.restart_needed ? (
        <Restart
          slug={waiting.receptionist}
          line={{ ...waitingLine, number: waiting.number }}
          onLine={() => void load()}
        />
      ) : null}
      {getting ? null : (
        <ul className="number-list">
          {numbers.map((entry) => (
            <NumberCard key={entry.number} entry={entry} install={install} changed={load} />
          ))}
        </ul>
      )}
    </section>
  );
}
