import { useCallback, useEffect, useState } from 'react';
import { Link } from 'wouter';
import type { PhoneEntry, RolePairing } from '../api/operations';
import type { PhoneLine } from '../api/person';
import { useServices } from '../app/services';
import { Button } from '../components/Button';
import { Company, Numbers, Restart } from './PhoneLine';

export function PhoneCard() {
  const { client } = useServices();
  const [empty, setEmpty] = useState(false);
  useEffect(() => {
    let active = true;
    client.call('numbers.list', {}).then(
      (result) => {
        if (active && result.kind === 'done') setEmpty(result.data.lines.length === 0);
      },
      () => undefined,
    );
    return () => {
      active = false;
    };
  }, [client]);
  return empty ? (
    <section className="card">
      <h2>Phone numbers</h2>
      <p>Choose a number callers can reach and who answers it.</p>
      <Link className="btn btn-primary" href="/numbers">
        Get a number
      </Link>
    </section>
  ) : null;
}

function EditLine({ line, roles, refresh }: { line: PhoneEntry; roles: RolePairing[]; refresh: () => void }) {
  const { client } = useServices();
  const [target, setTarget] = useState(line.target);
  const [assistant, setAssistant] = useState(line.assistant);
  const [allowed, setAllowed] = useState(line.allowed);
  const [label, setLabel] = useState(line.label);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const role = roles.find((r) => r.role === target);
  const choices = role ? [...new Set([role.default_assistant, ...role.allowed])] : [];
  async function save(release: boolean) {
    setBusy(true);
    try {
      const result = release
        ? await client.call('numbers.release', { number: line.number })
        : await client.call('numbers.assign', { number: line.number, target, assistant, allowed, label });
      setMessage(result.kind === 'done' ? result.data.message : 'Waiting for approval.');
      if (result.kind === 'done') refresh();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Could not update this number.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="card">
      <h2>{line.label || line.number}</h2>
      <p>
        {line.label ? line.number : null} · {line.company} · {line.live ? 'Live' : 'Not live'}
      </p>
      <p>
        {line.target} · {line.assistant} answers
      </p>
      <a href={`tel:${line.number}`}>Call it now</a>
      <p>
        {line.live
          ? `Expect a greeting from ${line.assistant}. Ask to leave a message.`
          : 'Restart Cardea and check the connection before calling.'}
      </p>
      <p>Last call · {line.last_call ? new Date(line.last_call).toLocaleString() : 'No calls yet'}</p>
      <label>
        Label
        <input maxLength={80} value={label} onChange={(e) => setLabel(e.target.value)} />
      </label>
      <label>
        Receptionist
        <select
          value={target}
          onChange={(e) => {
            const next = roles.find((r) => r.role === e.target.value);
            if (next) {
              setTarget(next.role);
              setAssistant(next.default_assistant);
              setAllowed([next.default_assistant]);
            }
          }}
        >
          {roles.map((r) => (
            <option key={r.role}>{r.role}</option>
          ))}
        </select>
      </label>
      <label>
        Default assistant
        <select value={assistant} onChange={(e) => setAssistant(e.target.value)}>
          {choices.map((a) => (
            <option key={a}>{a}</option>
          ))}
        </select>
      </label>
      {choices.length > 1 ? (
        <fieldset>
          <legend>Who can answer</legend>
          {choices.map((a) => (
            <label key={a}>
              <input
                type="checkbox"
                checked={a === assistant || allowed.includes(a)}
                disabled={a === assistant}
                onChange={(e) => setAllowed(e.target.checked ? [...allowed, a] : allowed.filter((x) => x !== a))}
              />
              {a}
            </label>
          ))}
        </fieldset>
      ) : null}
      {target !== line.target ? (
        <p>
          From now on, calls to {line.number} will go to {target}.
        </p>
      ) : null}
      <Button disabled={busy || !choices.includes(assistant)} onClick={() => void save(false)}>
        {target === line.target ? 'Save' : 'Move number'}
      </Button>
      <details>
        <summary>Let this number go</summary>
        <p>The phone company keeps charging until you cancel there.</p>
        <Button variant="danger" disabled={busy} onClick={() => void save(true)}>
          Stop answering this number
        </Button>
      </details>
      <p role="status">{message}</p>
    </section>
  );
}

export function PhoneNumbersScreen() {
  const { client, person } = useServices();
  const [items, setItems] = useState<PhoneEntry[]>([]);
  const [roles, setRoles] = useState<RolePairing[]>([]);
  const [accounts, setAccounts] = useState<Record<string, PhoneLine>>({});
  const [adding, setAdding] = useState(false);
  const [slug, setSlug] = useState('');
  const [acquired, setAcquired] = useState<PhoneLine | null>(null);
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    try {
      const [list, all] = await Promise.all([client.call('numbers.list', {}), client.call('roles.show', {})]);
      if (list.kind === 'done') setItems(list.data.lines);
      if (all.kind === 'done') {
        setRoles(all.data.roles);
        const pairs = await Promise.all(
          all.data.roles
            .filter((r) => r.audience === 'outside')
            .map(async (r) => [r.role, await person.phoneLine(r.role)] as const),
        );
        setAccounts(Object.fromEntries(pairs));
      }
      setError('');
    } catch {
      setError('Could not load phone settings.');
    }
  }, [client, person]);
  useEffect(() => {
    void load();
  }, [load]);
  const outside = roles.filter((r) => r.audience === 'outside');
  const line = accounts[slug];
  const props = line && {
    line,
    slug,
    onLine: (next: PhoneLine) => {
      setAccounts({ ...accounts, [slug]: next });
      if (next.number) {
        setAcquired(next);
        setAdding(false);
        void load();
      }
    },
  };
  return (
    <section className="phone-line">
      <h1 id="screen-title">Phone numbers</h1>
      {error ? (
        <p role="alert">
          {error} <Button onClick={() => void load()}>Retry</Button>
        </p>
      ) : null}
      {roles.some((r) => r.audience === 'inside') ? (
        <p>Inside receptionists answer your team only. They cannot take public numbers.</p>
      ) : null}
      <Button
        disabled={!outside.length}
        onClick={() => {
          setAdding(!adding);
          setSlug('');
          setAcquired(null);
        }}
      >
        {adding ? 'Cancel' : 'Get a number'}
      </Button>
      {adding ? (
        <>
          <section className="card">
            <h2>Phone company</h2>
            <p>
              Use a connected account or set one up for a receptionist. You can choose who answers after getting the
              number.
            </p>
            {Object.entries(accounts).map(([key, value]) => (
              <Button key={key} variant={key === slug ? 'primary' : 'secondary'} onClick={() => setSlug(key)}>
                {value.connected ? `Use ${value.company} · ${key}` : `Connect a company · ${key}`}
              </Button>
            ))}
          </section>
          {props ? props.line.connected ? <Numbers key={slug} {...props} /> : <Company key={slug} {...props} /> : null}
        </>
      ) : null}
      {acquired ? (
        <>
          <h2>Who answers {acquired.number}?</h2>
          {acquired.restart_needed ? <Restart slug={slug} line={acquired} onLine={setAcquired} /> : null}
        </>
      ) : null}
      {[...items]
        .sort((a, b) => Number(b.number === acquired?.number) - Number(a.number === acquired?.number))
        .map((item) => (
          <EditLine key={item.number} line={item} roles={outside} refresh={load} />
        ))}
    </section>
  );
}
