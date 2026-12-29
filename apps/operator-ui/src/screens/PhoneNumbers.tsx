// Phone numbers (PANT-3521): every number of the install, who answers each and whether calls arrive, and getting
// another one. Getting a number is the same steps as the Phone line page (company, keys, look, confirm the price),
// then who answers it. A company that is connected already is offered again; its keys stay on the server.
// Only a signed-in person changes a number here, through the person client. Labels and names are operator text and
// are shown as plain text. Who answers a number is set on its own card; who does the role is set on the Assistants
// page. A card whose number is answered by somebody other than the role says so in words and leads there (PANT-3614).
import { type FormEvent, useCallback, useEffect, useId, useState } from 'react';
import { Link } from 'wouter';
import { OperationError } from '../api/client';
import { type PhoneEntry, type RolePairing, untrustedAt } from '../api/operations';
import type { PhoneAnswer, PhoneLine } from '../api/person';
import { useNameOf } from '../app/receptionists';
import { useSelection, useServices } from '../app/services';
import { Button } from '../components/Button';
import { Failed, Loading } from '../components/Loading';
import { StatusLine } from '../components/StatusLine';
import { SETUP_HELPER } from '../setup/setup-helper';
import { Numbers } from './ChooseNumber';
import { type Answers, Company, NotAnswering, Restart, readAnswers, readable } from './PhoneLine';
import { useStep } from './step';
import { listOf, rolesPath, sharingOf, whoDoes } from './who-answers';

export const NUMBERS_PATH = '/numbers';
export const NUMBERS_TITLE = 'Phone numbers';
export const GET_A_NUMBER = 'Get a number';
export const STILL_CHARGED = 'The phone company keeps charging for it until you cancel the number there.';
/** The registered-name lookup (CNAM, PANT-3641): what it costs, said beside the switch and before it is turned on. */
export const NAME_LOOKUP_BILLED =
  'The phone company bills each call while this is on, whether or not it finds a name. US numbers only.';
export const NAME_LOOKUP_SHOWN =
  'The name shows as "listed as" on the call. Anyone can register any name, so it is not proof of who is calling. It unlocks nothing and the receptionist never says it.';

type Entry = PhoneEntry & { label: string };

interface Install {
  numbers: Entry[];
  roles: RolePairing[];
  /** What the operator calls a receptionist, by slug. */
  name(slug: string): string;
  /** What an assistant is called; one shares its slug with its receptionist. */
  who(slug: string): string;
  /** The phone line of each receptionist for people outside. */
  lines: ReadonlyMap<string, PhoneLine>;
  /** Whether each receptionist with a number answers people; null when that could not be read. */
  answers: ReadonlyMap<string, Answers | null>;
}

const titleOf = (company: string) => {
  const id = company.replace(/^numbers\./, '');
  return id === 'sip-trunk' ? 'SIP trunk' : id.charAt(0).toUpperCase() + id.slice(1);
};
const assistantsOf = (role: RolePairing | undefined) =>
  role === undefined ? [] : [...new Set([role.default_assistant, ...role.allowed])];

/** Who answers calls to the number, as the server picks: the number's line narrows the role's assistants. */
export function numberAnswerers(entry: Pick<PhoneEntry, 'assistant' | 'allowed'>, role: RolePairing): string[] {
  const sharing = sharingOf(role);
  if (sharing.length === 0) return [entry.assistant];
  const kept = [...new Set([entry.assistant, ...entry.allowed])].filter((one) => sharing.includes(one));
  return kept.length > 1 ? kept : [entry.assistant];
}

/** Who answers the role when no number narrows it. */
const roleAnswerers = (role: RolePairing) => {
  const sharing = sharingOf(role);
  return sharing.length === 0 ? [role.default_assistant] : sharing;
};

/** The words for a number answered by somebody other than its role says, or null when they agree. */
export function unlikeRole(
  entry: Pick<PhoneEntry, 'assistant' | 'allowed'>,
  role: RolePairing,
  who: (slug: string) => string,
  name: string,
): string | null {
  const here = numberAnswerers(entry, role);
  const there = roleAnswerers(role);
  if ([...here].sort().join() === [...there].sort().join()) return null;
  const names = listOf(here.map(who));
  return `${names} ${here.length > 1 ? 'answer' : 'answers'} this number, while for ${name} the role says ${whoDoes(role, who)}.`;
}

const when = (at: string) => new Date(at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

/** How often Home asks again whether calls arrive, so its warning clears by itself. */
export const LINES_REFRESH_MS = 60_000;

/** On Home while calls to a number do not arrive (PANT-3652): which number, why, and where to look. */
export function LinesDown() {
  const { client } = useServices();
  const [down, setDown] = useState<Entry[]>([]);
  useEffect(() => {
    let live = true;
    const read = () =>
      void client.call('numbers.list', {}).then(
        (result) => {
          if (!live || result.kind !== 'done') return;
          setDown(
            result.data.numbers.flatMap((entry, i) =>
              entry.state === 'problem'
                ? [{ ...entry, label: untrustedAt(result.untrusted, `numbers[${i}].label`)?.text ?? '' }]
                : [],
            ),
          );
        },
        // The last answer stays; the next minute asks again.
        () => undefined,
      );
    read();
    const timer = setInterval(read, LINES_REFRESH_MS);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [client]);
  if (down.length === 0) return null;
  return (
    <div>
      {down.map((entry) => (
        <StatusLine key={entry.number} tone="bad">
          Calls to {entry.label || entry.number} do not arrive. {entry.problem}{' '}
          <Link href={NUMBERS_PATH}>See the number</Link>
        </StatusLine>
      ))}
    </div>
  );
}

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
          {`From then on ${install.name(to)} answers every call to ${readable(entry.number)}, not ${install.name(entry.receptionist)}.`}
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

/** Copies the full number and says so for a moment. */
function CopyNumber({ number }: { number: string }) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  useEffect(() => {
    if (state !== 'copied') return;
    const timer = setTimeout(() => setState('idle'), 2_000);
    return () => clearTimeout(timer);
  }, [state]);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(number);
      setState('copied');
    } catch {
      setState('failed');
    }
  };
  const word = state === 'copied' ? 'Copied' : 'Copy';
  return (
    <>
      <Button variant="quiet" aria-label={`${word}: ${readable(number)}`} onClick={copy}>
        {word}
      </Button>
      <span className={state === 'failed' ? 'small muted' : 'visually-hidden'} role="status">
        {state === 'copied' ? 'Copied' : state === 'failed' ? 'Select the number and copy it' : ''}
      </span>
    </>
  );
}

function NumberCard({ entry, install, changed }: { entry: Entry; install: Install; changed(): Promise<void> }) {
  const { person } = useServices();
  const [open, setOpen] = useState<'edit' | 'go' | 'names' | null>(null);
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
  const number = readable(entry.number);
  const answers = install.answers.get(entry.receptionist) ?? null;
  const off = entry.state === 'live' && answers?.on === false;
  const role = install.roles.find((one) => one.role === entry.receptionist);
  const unlike = role ? unlikeRole(entry, role, install.who, install.name(role.role)) : null;
  // Plivo and Twilio look up registered names, for US numbers; one that is on can always be turned off.
  const names =
    entry.name_lookup ||
    ((entry.company === 'numbers.plivo' || entry.company === 'numbers.twilio') && entry.number.startsWith('+1'));
  return (
    <li className="card number-card" aria-labelledby={`${id}-number`}>
      <div className="card-h">
        <h2 id={`${id}-number`}>{number}</h2>
        {entry.label ? <span className="muted">{entry.label}</span> : null}
        <CopyNumber number={entry.number} />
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
        {names ? (
          <div data-name-lookup={entry.name_lookup ? 'on' : 'off'}>
            <dt>Caller's registered name</dt>
            <dd>
              {entry.name_lookup ? 'Looked up' : 'Off'}
              <span className="small muted"> {NAME_LOOKUP_BILLED}</span>
              {entry.name_lookup_changed_at ? (
                <p className="small" data-changed-there>
                  {`Somebody turned this ${entry.name_lookup ? 'on' : 'off'} at ${titleOf(entry.company)}. Cardea noticed it ${when(entry.name_lookup_changed_at)} and follows it. ${
                    entry.name_lookup
                      ? 'To stop it, use “Stop looking up names” below.'
                      : 'To have it back, turn it on below.'
                  }`}
                </p>
              ) : null}
            </dd>
          </div>
        ) : null}
      </dl>
      {role && unlike ? (
        <p className="small" data-unlike-role>
          {unlike} <Link href={rolesPath(role.role)}>Change who does the role under Assistants</Link>
        </p>
      ) : null}
      {off ? (
        <NotAnswering slug={entry.receptionist} facts={answers.facts} changed={() => void changed()} />
      ) : entry.state === 'live' ? (
        <StatusLine tone={answers ? 'ok' : 'info'} still>
          {answers ? 'Live. Calls arrive.' : 'Connected.'}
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
      ) : open === 'names' ? (
        <section className="phone-buy" aria-label={`Look up callers' registered names: ${number}`}>
          <h3>Look up the registered name of each caller to {number}?</h3>
          <p>{`${NAME_LOOKUP_BILLED} ${NAME_LOOKUP_SHOWN}`}</p>
          <div className="actions">
            <Button
              disabled={busy}
              onClick={() => act(() => person.lookUpNames(entry.receptionist, entry.number, true))}
            >
              {busy ? 'Turning it on...' : 'Turn it on'}
            </Button>
            <Button variant="secondary" disabled={busy} onClick={() => setOpen(null)}>
              Leave it off
            </Button>
          </div>
        </section>
      ) : open === 'go' ? (
        <section className="phone-buy" aria-label={`Let ${number} go`}>
          <h3>Let {number} go?</h3>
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
          {entry.state === 'live' && !off ? (
            <div className="number-call">
              <a className="btn btn-primary" href={`tel:${entry.number}`}>
                Call it now
              </a>
              <p className="small muted">
                {`${install.who(entry.assistant)} greets you, says it is not a person when asked, and asks what the call is about. Say you want to leave a message, then look for it under Conversations.${answers ? '' : ' If nobody answers, switch answering on under Settings.'}`}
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
              aria-label={`Change who answers: ${number}`}
              onClick={() => setOpen('edit')}
            >
              Change who answers
            </Button>
            {names && entry.name_lookup ? (
              <Button
                variant="quiet"
                disabled={busy}
                aria-label={`Stop looking up names: ${number}`}
                onClick={() => act(() => person.lookUpNames(entry.receptionist, entry.number, false))}
              >
                Stop looking up names
              </Button>
            ) : names ? (
              <Button
                variant="quiet"
                disabled={busy}
                aria-label={`Look up callers' names: ${number}`}
                onClick={() => setOpen('names')}
              >
                Look up callers' names
              </Button>
            ) : null}
            <Button variant="quiet" disabled={busy} aria-label={`Let it go: ${number}`} onClick={() => setOpen('go')}>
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
  const unconnected = outside.filter(([, line]) => !line.connected && (line.number === null || line.unfinished));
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
        <h2 id="number-who">3. Who answers {readable(entry.number)}?</h2>
        <p>The number is yours. You can change this at any time.</p>
        {waiting.length > 0 ? (
          <p className="small muted">{`After this one: ${waiting.map(readable).join(', ')}.`}</p>
        ) : null}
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
                <strong>{free[1].unfinished ? free[1].company : 'Another phone company or account'}</strong>
                <span className="small muted">
                  {free[1].unfinished
                    ? `One step left for ${install.name(free[0])}. No keys are needed again.`
                    : `You need its keys. It is connected for ${install.name(free[0])}.`}
                </span>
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
  const nameOf = useNameOf();
  const [read, setRead] = useState<Omit<Install, 'name'> | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [getting, setGetting] = useState(false);

  const load = useCallback(async () => {
    setFailed(null);
    try {
      const [numbers, roles, assistants] = await Promise.all([
        client.call('numbers.list', {}),
        client.call('roles.show', {}),
        client.call('assistants.list', {}),
      ]);
      if (numbers.kind !== 'done' || roles.kind !== 'done' || assistants.kind !== 'done') throw new Error('not read');
      const people = new Map(
        assistants.data.assistants.map((one, index) => [
          one.slug,
          untrustedAt(assistants.untrusted, `assistants[${index}].name`)?.text || one.slug,
        ]),
      );
      const pairings = roles.data.roles.filter((one) => one.role !== SETUP_HELPER);
      const outside = pairings.filter((one) => one.audience === 'outside');
      const lines = await Promise.all(outside.map(async ({ role }) => [role, await person.phoneLine(role)] as const));
      const answering = [...new Set(numbers.data.numbers.map((one) => one.receptionist))];
      const answers = await Promise.all(
        answering.map(async (slug) => [slug, await readAnswers(client, slug)] as const),
      );
      setRead({
        numbers: numbers.data.numbers.map((one, index) => ({
          ...one,
          label: untrustedAt(numbers.untrusted, `numbers[${index}].label`)?.text ?? '',
        })),
        roles: pairings,
        who: (slug) => people.get(slug) ?? slug,
        lines: new Map(lines),
        answers: new Map(answers),
      });
    } catch (error) {
      setFailed(error instanceof OperationError ? error.message : 'Your phone numbers could not be read.');
    }
  }, [client, person]);
  useEffect(() => {
    void load();
  }, [load]);

  if (read === null) {
    return (
      <section aria-labelledby="screen-title">
        <h1 id="screen-title">{NUMBERS_TITLE}</h1>
        {failed ? <Failed retry={() => void load()}>{failed}</Failed> : <Loading what="your phone numbers" />}
      </section>
    );
  }
  const install: Install = { ...read, name: nameOf };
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
