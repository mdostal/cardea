// Getting a phone number, start to end, in the browser (PANT-3453, D110): pick the phone company and paste its
// keys, pick a number you have or one on offer (ChooseNumber.tsx), restart Cardea. The server
// refuses a purchase that this session was not shown a moment ago. A key goes from its box into one request and
// is never read into the page's state. Text from the phone company is rendered as text.
import { type FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'wouter';
import { OperationError, type OperationsClient, type PendingApproval } from '../api/client';
import type { PhoneLine as State } from '../api/person';
import { ApproveHere } from '../app/ApproveHere';
import { ANSWERING } from '../app/connections';
import { useNameOf } from '../app/receptionists';
import { useServices } from '../app/services';
import { Button } from '../components/Button';
import { ConfirmButton } from '../components/ConfirmButton';
import { Failed, Loading } from '../components/Loading';
import { StatusLine } from '../components/StatusLine';
import { KEY_KEPT, KeyBoxes, takeKeys } from '../setup/AdapterKeyForm';
import { BackLink, useFromSetup } from '../setup/BackToSetup';
import { TALK_PATH } from '../setup/first/state';
import { BACK_TO_SETUP, SETUP_RETURN_PATH } from '../setup/paths';
import { Numbers } from './ChooseNumber';
import { SHARED_BEFORE } from './Knowledge';
import { PublicAddress, usePublicAddress } from './PublicAddress';
import { reconfigurePath, SETTINGS_PATH } from './Settings';
import { useStep, words } from './step';
import { YourOwnPhone } from './YourOwnPhone';

export const PHONE_TITLE = 'Phone line';
export const CONNECT_PHONE = 'Connect';
export const FINISH_PHONE = 'Finish connecting';
export const FREE_LINK = 'Use a free link for now';
export const RESTART_NOW = 'Restart Cardea now';
/** PANT-3715: the account and its keys cost nothing here; only Buy, later, does. */
export const SIGN_UP_BUYS_NOTHING =
  'Making the account and typing its keys here buys nothing. You choose a number and see its price next, and only Buy spends money.';
export const TALK_BY_VOICE = 'talk to it by voice';
/** How often, and how long, the page asks whether Cardea is back after a restart. */
const BACK_EVERY_MS = 2_000;
const BACK_WITHIN_MS = 90_000;

/** The country codes of one and two digits; every other one has three. */
const WRITTEN = /^\+(1|7|2[07]|3[0-469]|4[013-9]|5[1-8]|6[0-6]|8[1246]|9[0-58]|\d{3})(\d+)$/;

/** A number in groups a person can read out: `+1 555 010 0199`. Anything else stays as it is. */
export function readable(number: string): string {
  const [, country, rest] = WRITTEN.exec(number) ?? [];
  return country && rest ? `+${country} ${rest.replace(/\d{3}(?=\d{2})/g, '$& ')}` : number;
}

/** Whether a receptionist answers people outside, and whether it has facts to answer from. */
export interface Answers {
  on: boolean;
  facts: boolean;
}

/** Null when this session cannot read it: then nothing is claimed. */
export async function readAnswers(client: OperationsClient, slug: string): Promise<Answers | null> {
  const shown = await client.call('settings.show', { slug }).catch(() => null);
  if (shown?.kind !== 'done') return null;
  const row = shown.data.settings.find(({ setting }) => setting === ANSWERING);
  if (row === undefined) return null;
  return {
    on: String(row.value) === 'true',
    facts: shown.data.knowledge_entries?.some(({ level }) => level === 'public') ?? false,
  };
}

/** Connected but switched off: says so, and asks for the same change as Settings, approved here (D41, D110). */
export function NotAnswering({ slug, facts, changed }: { slug: string; facts: boolean; changed(): void }) {
  const { client } = useServices();
  const nameOf = useNameOf();
  const [approval, setApproval] = useState<PendingApproval | null>(null);
  const { problem, run } = useStep();
  return (
    <div className="number-call" data-answering="off">
      <StatusLine tone="warn" still>{`Connected, but ${nameOf(slug)} is not answering people yet`}</StatusLine>
      {approval ? (
        <div className="pending-approval" data-approval={approval.id}>
          <ApproveHere id={approval.id} onApproved={changed} onRefused={() => setApproval(null)} />
        </div>
      ) : (
        <ConfirmButton
          label="Switch answering on"
          run={(confirm) =>
            run(async () => {
              const result = facts
                ? await client.call(
                    'knowledge.facts.share',
                    { slug, list: SHARED_BEFORE, others: [], answering: true },
                    { confirm },
                  )
                : await client.call('settings.set', { slug, key: ANSWERING, value: 'true' }, { confirm });
              if (result.kind === 'pending_approval') setApproval(result.approval);
              else changed();
            })
          }
        />
      )}
      {problem ? <StatusLine tone="bad">{problem}</StatusLine> : null}
    </div>
  );
}

/** The company is connected and its keys are kept: only what hears the calls is missing. */
function Finish({ slug, line, onLine }: { slug: string; line: State; onLine(line: State): void }) {
  const { person } = useServices();
  const { busy, problem, run } = useStep();
  const company = line.companies.find((one) => one.title === line.company);
  if (company === undefined) return null;
  const finish = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    const keys = takeKeys(event.currentTarget, company.keys);
    void run(async () => onLine(await person.connectPhone(slug, company.id, keys)));
  };
  return (
    <section className="card" aria-labelledby="phone-finish">
      <h2 id="phone-finish">One step left</h2>
      <p>{`${company.title} is connected, but nobody hears the calls yet.`}</p>
      <p>{company.about}</p>
      <form className="model-key" onSubmit={finish} autoComplete="off">
        <KeyBoxes title="" keys={company.keys} disabled={busy} />
        {company.keys.length > 0 ? <p className="small muted">{KEY_KEPT}</p> : null}
        {problem ? <StatusLine tone="bad">{problem}</StatusLine> : null}
        <Button type="submit" disabled={busy}>
          {busy ? 'Finishing...' : FINISH_PHONE}
        </Button>
      </form>
    </section>
  );
}

export function Company(props: { slug: string; line: State; onLine(line: State): void }) {
  return props.line.unfinished ? <Finish {...props} /> : <ChooseCompany {...props} />;
}

function ChooseCompany({ slug, line, onLine }: { slug: string; line: State; onLine(line: State): void }) {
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
      <p>{SIGN_UP_BUYS_NOTHING}</p>
      <p className="small muted">
        No account yet? Your receptionist works without a number: <Link href={TALK_PATH}>{TALK_BY_VOICE}</Link> now, and
        come back for the number later.
      </p>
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
        Another phone company? In Settings, choose{' '}
        <Link href={reconfigurePath('numbers')}>where the number comes from</Link> and{' '}
        <Link href={reconfigurePath('channel')}>how calls arrive</Link>, then come back.
      </p>
    </section>
  );
}

/** The one restart after which calls reach a new number. */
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
      <h2 id="phone-restart">Switch the line on</h2>
      <p>
        <strong>{readable(line.number ?? '')}</strong> is yours. Cardea has to restart once before calls can reach it.
        That takes a few seconds and ends any talk going on now.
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
      <StatusLine tone="bad">{`Calls to ${readable(number)} do not reach Cardea yet: ${problem ?? line.problem}`}</StatusLine>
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

/**
 * On a server the calls get an address of the operator's own before the number is chosen, so the number is pointed at
 * it once. Skipping it leaves the free link, whose address changes at each start.
 */
function AddressFirst({ onSkip, ...rest }: Parameters<typeof PublicAddress>[0] & { onSkip(): void }) {
  return (
    <section className="card" aria-labelledby="phone-address">
      <h2 id="phone-address">First, an address for the calls</h2>
      <p>The phone company sends each call to a web address. This server can have its own, under a name you own.</p>
      <PublicAddress {...rest} />
      <Button variant="quiet" onClick={onSkip}>
        {FREE_LINK}
      </Button>
    </section>
  );
}

/**
 * On a computer of their own, before the first number: the free link works at once, the fixed address does not change.
 * A free link that does not work is said here too, whatever was connected.
 */
function AddressChoice({ address, onAddress }: Parameters<typeof PublicAddress>[0]) {
  return (
    <details className="card">
      <summary>How calls reach this computer</summary>
      <PublicAddress address={address} onAddress={onAddress} />
    </details>
  );
}

/** The number is connected; "answers" is claimed only when the receptionist is switched on too. */
function Connected({ slug, number }: { slug: string; number: string }) {
  const { client } = useServices();
  const fromSetup = useFromSetup();
  const [answers, setAnswers] = useState<Answers | null>(null);
  const [round, setRound] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `round` changes only to read it again.
  useEffect(() => {
    let live = true;
    void readAnswers(client, slug).then((now) => live && setAnswers(now));
    return () => {
      live = false;
    };
  }, [client, slug, round]);
  const more = (
    <>
      Who answers it, and more numbers, are under <Link href="/numbers">Phone numbers</Link>.
    </>
  );
  if (answers?.on === false) {
    return (
      <section className="card">
        <p>
          <strong>{readable(number)}</strong>
        </p>
        <NotAnswering slug={slug} facts={answers.facts} changed={() => setRound((n) => n + 1)} />
        <p>{more}</p>
        {fromSetup ? (
          <Link href={SETUP_RETURN_PATH} className="btn btn-secondary">
            {BACK_TO_SETUP}
          </Link>
        ) : null}
      </section>
    );
  }
  return (
    <section className="card">
      <StatusLine tone="ok" still>{`${readable(number)} is connected.`}</StatusLine>
      <p>
        Call it to try it out.{' '}
        {answers === null ? (
          <>
            If it does not answer people yet, switch answering on under <Link href={SETTINGS_PATH}>Settings</Link>.{' '}
          </>
        ) : null}
        {more}
      </p>
      {fromSetup ? (
        <Link href={SETUP_RETURN_PATH} className="btn btn-primary">
          {BACK_TO_SETUP}
        </Link>
      ) : null}
    </section>
  );
}

export function PhoneLine({ slug }: { slug: string }) {
  const { person } = useServices();
  const { address, setAddress } = usePublicAddress();
  const [skipped, setSkipped] = useState(false);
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
    if (address?.certificates && address.state !== 'answers' && line.number === null && !skipped) {
      return <AddressFirst address={address} onAddress={setAddress} onSkip={() => setSkipped(true)} />;
    }
    if (line.unfinished) return <Company {...next} />;
    if (line.number !== null && line.problem !== null) return <Retry {...next} />;
    if (line.restart_needed) return <Restart {...next} />;
    if (line.number !== null) return <Connected slug={slug} number={line.number} />;
    return line.connected ? <Numbers {...next} onLine={(now) => setLine(now)} /> : <Company {...next} />;
  };
  return (
    <section aria-labelledby="screen-title" className="phone-line">
      <p className="small">
        <BackLink href={SETTINGS_PATH}>Back to Settings</BackLink>
      </p>
      <h1 id="screen-title">{PHONE_TITLE}</h1>
      <p>People call this number and your assistant answers.</p>
      {step()}
      {address && !address.certificates ? <AddressChoice address={address} onAddress={setAddress} /> : null}
      <YourOwnPhone />
    </section>
  );
}
