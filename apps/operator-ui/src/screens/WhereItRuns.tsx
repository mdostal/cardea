// Settings, "Where it runs" (PANT-3529): the steps of docs/deploy.md in the browser, from this computer to a
// server. What Cardea does itself has a button: start at boot, check for a new release, show server prices
// (OVH US and Vultr, which need no key), and ask to move a receptionist, install an update or back it up. Those
// three only store a pending approval, approved with `cardea approve <id>` at the terminal. Renting and giving
// back a server take the provider's keys at the terminal, so the page shows those commands.
import { type FormEvent, type ReactNode, useCallback, useEffect, useState } from 'react';
import { Link } from 'wouter';
import { OperationError, type PendingApproval } from '../api/client';
import type { HostOffer, ServiceKind, UpdateCheck, WhereShown } from '../api/operations';
import { useServices } from '../app/services';
import { Button } from '../components/Button';
import { Failed, Loading } from '../components/Loading';
import { StatusLine } from '../components/StatusLine';
import { APPROVALS_PATH, WAITING } from '../wizard/Review';
import { PublicAddressHere } from './PublicAddress';
import { SETTINGS_PATH, VOICES_PATH } from './Settings';

export const WHERE_TITLE = 'Where it runs';
export const START_AT_BOOT = 'Start Cardea at boot';
export const CHECK_UPDATES = 'Check for a new release';
export const SHOW_PRICES = 'Show prices now';
export const ASK_MOVE = 'Ask to move it';
export const ASK_UPDATE = 'Ask to install it';
export const ASK_BACKUP = 'Ask for a backup';

const words = (error: unknown) => (error instanceof OperationError ? error.message : 'That did not work. Try again.');

/** The providers whose prices are shown without an account; the others need a key typed at the terminal. */
const OPEN_PRICES = [
  { id: 'host.ovh-us', title: 'OVH US (VPS-2)' },
  { id: 'host.vultr', title: 'Vultr' },
] as const;

/** The rough monthly ranges of docs/deploy.md, checked 2026-12-25; the quote is the number to trust. */
const PLACES: readonly { where: string; good: string; size: string; cost: string }[] = [
  {
    where: 'This computer',
    good: 'trying it, or a computer that is always on',
    size: 'what you have',
    cost: 'nothing extra',
  },
  {
    where: 'A server you have',
    good: 'you already pay for a Linux server',
    size: '2 cores, 4 GB',
    cost: 'what you pay now',
  },
  {
    where: 'OVH US, rented by Cardea',
    good: 'the shortest rented path',
    size: 'VPS-2: 4 cores, 8 GB',
    cost: 'about $8.50 to $10',
  },
  { where: 'Hetzner Cloud', good: 'regions in Europe and the US', size: '2 cores, 4 GB', cost: 'about $6 to $12' },
  { where: 'Vultr', good: 'many regions', size: '2 cores, 4 GB', cost: 'about $20 to $24' },
  { where: 'DigitalOcean', good: 'many regions', size: '2 cores, 4 GB', cost: 'about $24' },
  { where: 'IONOS Cloud', good: 'IONOS customers', size: '2 cores, 4 GB', cost: 'by the hour; shown to an account' },
];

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

function Command({ children }: { children: ReactNode }) {
  return (
    <pre className="command">
      <code>{children}</code>
    </pre>
  );
}

/** A change asked for from the browser: it waits for the terminal. */
function Waiting({ approval }: { approval: PendingApproval }) {
  return (
    <div className="stack">
      <StatusLine tone="warn">
        {WAITING}: {approval.summary}
      </StatusLine>
      <p className="small">Approve it at the terminal of the machine that runs Cardea:</p>
      <Command>cardea approve {approval.id}</Command>
      <p className="small muted">
        It is also listed under <Link href={APPROVALS_PATH}>pending approvals</Link>.
      </p>
    </div>
  );
}

function Lines({ lines }: { lines: readonly string[] }) {
  if (lines.length === 0) return null;
  return (
    <ul className="small">
      {lines.map((line) => (
        <li key={line}>{line}</li>
      ))}
    </ul>
  );
}

function bootLine(shown: WhereShown): { tone: 'ok' | 'warn'; text: string } {
  const service = shown.service;
  if (service === null) return { tone: 'warn', text: 'Cardea runs only while it is started by hand.' };
  if (!service.enabled || !service.active)
    return { tone: 'warn', text: `A ${service.kind} service is installed but not running.` };
  if (service.starts_at_boot === false)
    return { tone: 'warn', text: 'It runs as a service, but only while you are logged in.' };
  return { tone: 'ok', text: `It runs as a ${service.kind} service and starts at boot.` };
}

/** Whether this copy answers, what is still to paste after a move, and the way in to a server. */
function Standing({ shown }: { shown: WhereShown }) {
  return (
    <>
      {shown.moved ? (
        <>
          <StatusLine tone="warn">This install moved somewhere else and answers nothing here.</StatusLine>
          <p>To answer here again, stop the other one first, then run:</p>
          <Command>cardea where answer</Command>
        </>
      ) : null}
      {!shown.moved && shown.held.length > 0 ? (
        <>
          <StatusLine tone="warn">
            This is a copy, so it leaves the phone numbers of {shown.held.join(', ')} alone.
          </StatusLine>
          <p>When the other copy has stopped, run:</p>
          <Command>cardea where answer</Command>
        </>
      ) : null}
      {shown.keys.length > 0 ? (
        <div>
          <p>Keys never travel. Paste these again, each where it is used:</p>
          <ul aria-label="Keys to paste again">
            {shown.keys.map((key) => (
              <li key={`${key.receptionist}-${key.adapter}-${key.name}`}>
                {key.receptionist}: <code>{key.name}</code> for {key.adapter}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {shown.server ? (
        <>
          <p>
            This is a server, and this page is not on the internet. On your own computer, keep this running and open{' '}
            <code>{shown.server.open}</code>:
          </p>
          <Command>{shown.server.tunnel}</Command>
        </>
      ) : null}
    </>
  );
}

function MoveAll() {
  return (
    <section className="card" aria-labelledby="where-all">
      <h2 id="where-all">Move everything at once</h2>
      <p>
        All receptionists with their names, knowledge, contacts, numbers and settings, there or back again. Keys stay
        behind: the other side lists which to paste. This install stops answering when it is packed. On this machine:
      </p>
      <Command>cardea where pack --to &lt;private folder&gt;</Command>
      <p>Copy the folder it names to the other machine, and there run:</p>
      <Command>cardea where unpack --from &lt;folder&gt;</Command>
      <p className="small muted">
        A server set up with <code>docs/install-server.md</code> takes it with <code>cardea-server unpack</code>. The
        folder holds callers' data, so delete it on both sides afterwards.
      </p>
    </section>
  );
}

function ThisComputer() {
  const { client } = useServices();
  const [shown, setShown] = useState<WhereShown>();
  const [failed, setFailed] = useState<string>();
  const [kind, setKind] = useState<ServiceKind>('systemd');
  const [lines, setLines] = useState<string[]>([]);
  const { busy, problem, run } = useStep();

  const load = useCallback(
    async (signal?: AbortSignal) => {
      const result = await client.call('where.show', {}, signal ? { signal } : {});
      if (result.kind === 'done') setShown(result.data);
    },
    [client],
  );
  useEffect(() => {
    const controller = new AbortController();
    load(controller.signal).catch((error) => {
      if (!controller.signal.aborted) setFailed(words(error));
    });
    return () => controller.abort();
  }, [load]);

  const install = () =>
    run(async () => {
      const result = await client.call('where.service.install', { kind });
      if (result.kind === 'done') setLines(result.data.lines);
      await load();
    });

  const line = shown ? bootLine(shown) : undefined;
  return (
    <section className="card" aria-labelledby="where-here">
      <h2 id="where-here">1. This computer</h2>
      {failed ? (
        <Failed
          retry={() => {
            setFailed(undefined);
            load().catch((error) => setFailed(words(error)));
          }}
        >
          {failed}
        </Failed>
      ) : null}
      {!shown && !failed ? <Loading what="where Cardea runs" lines={1} /> : null}
      {line ? <StatusLine tone={line.tone}>{line.text}</StatusLine> : null}
      {shown ? <Standing shown={shown} /> : null}
      <p>
        To answer calls while you are away, Cardea runs as a service of your user that starts with the computer. Use
        systemd for Node, or Podman for a container. On a Mac, keep it running in a terminal instead.
      </p>
      <fieldset disabled={busy} className="actions">
        <legend className="sr-only">How the service runs</legend>
        {(['systemd', 'podman'] as const).map((one) => (
          <label key={one} className="opt">
            <input type="radio" name="service-kind" checked={kind === one} onChange={() => setKind(one)} />
            <span>{one}</span>
          </label>
        ))}
        <Button onClick={() => void install()} disabled={busy}>
          {busy ? 'Installing…' : START_AT_BOOT}
        </Button>
      </fieldset>
      {problem ? <p role="alert">{problem}</p> : null}
      <Lines lines={lines} />
      <p className="small muted">
        If it says your user does not linger, the service runs only while you are logged in; run the one command it
        names. To stop it: <code>cardea where service remove</code>.
      </p>
    </section>
  );
}

function Choose() {
  return (
    <section className="card" aria-labelledby="where-choose">
      <h2 id="where-choose">2. Choose where it runs</h2>
      <div className="table-scroll">
        <table>
          <thead>
            <tr>
              <th scope="col">Where</th>
              <th scope="col">Good for</th>
              <th scope="col">Size</th>
              <th scope="col">Monthly cost of the server</th>
            </tr>
          </thead>
          <tbody>
            {PLACES.map((place) => (
              <tr key={place.where}>
                <th scope="row">{place.where}</th>
                <td>{place.good}</td>
                <td>{place.size}</td>
                <td>{place.cost}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="small muted">
        Rough ranges from the providers' public price pages, checked 2026-12-25. Cardea reads the live price when it
        quotes and again before it orders, and stops if it changed. Phone calls fit in 2 GB; each meeting in a browser
        needs about 1.3 GB more. The model, the voice and the phone number are billed to your own keys wherever Cardea
        runs: see <Link href={VOICES_PATH}>Voices and models</Link>.
      </p>
    </section>
  );
}

function Prices() {
  const { client } = useServices();
  const [provider, setProvider] = useState<string>(OPEN_PRICES[0].id);
  const [offers, setOffers] = useState<HostOffer[]>();
  const { busy, problem, run } = useStep();
  const quote = () =>
    run(async () => {
      const result = await client.call('host.quote', { provider });
      if (result.kind !== 'done') return;
      const list = 'offers' in result.data ? result.data.offers : [result.data];
      setOffers([...list].sort((a, b) => Number(a.monthlyUsd) - Number(b.monthlyUsd)).slice(0, 8));
    });
  return (
    <section className="card" aria-labelledby="where-rent">
      <h2 id="where-rent">3. A rented server</h2>
      <p>Cardea can rent one for you. See the prices now; nothing is ordered.</p>
      <div className="actions">
        <select
          className="field"
          aria-label="Provider"
          value={provider}
          disabled={busy}
          onChange={(event) => setProvider(event.target.value)}
        >
          {OPEN_PRICES.map((one) => (
            <option key={one.id} value={one.id}>
              {one.title}
            </option>
          ))}
        </select>
        <Button variant="secondary" onClick={() => void quote()} disabled={busy}>
          {busy ? 'Asking…' : SHOW_PRICES}
        </Button>
      </div>
      {problem ? <p role="alert">{problem}</p> : null}
      {offers ? (
        offers.length === 0 ? (
          <p>The provider offers no server of the size Cardea needs here.</p>
        ) : (
          <ul aria-label="Prices now">
            {offers.map((offer) => (
              <li key={`${offer.region}-${offer.plan}`}>
                {offer.plan} in {offer.region}: ${offer.monthlyUsd} a month
              </li>
            ))}
          </ul>
        )
      ) : null}
      <p>
        Renting spends money and takes the provider's keys, so it is done at the terminal. For OVH US, which orders,
        logs in and installs for you:
      </p>
      <Command>
        {
          'cardea host quote --region US-EAST-VA\ncardea host rent <slug> --region US-EAST-VA --monthly-usd <price>\ncardea approve <id>'
        }
      </Command>
      <p>For Hetzner, Vultr, DigitalOcean or IONOS, rent it, then move the receptionist to it (step 4):</p>
      <Command>
        {
          'cardea host quote --provider host.vultr --json\ncardea host rent <slug> --provider host.vultr --region ewr --plan <plan> --monthly-usd <price>\ncardea approve <id>'
        }
      </Command>
      <p className="small muted">
        Hetzner, DigitalOcean and IONOS need a key even for the quote; Hetzner also needs <code>--ssh-id</code>.
      </p>
    </section>
  );
}

function Move({ slug }: { slug: string }) {
  const { client } = useServices();
  const [host, setHost] = useState('');
  const [approval, setApproval] = useState<PendingApproval>();
  const { busy, problem, run } = useStep();
  const ask = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const to = host.trim();
    if (!to) return;
    void run(async () => {
      const result = await client.call('where.move', { slug, host: to });
      if (result.kind === 'pending_approval') setApproval(result.approval);
    });
  };
  return (
    <section className="card" aria-labelledby="where-move">
      <h2 id="where-move">4. Move it to a server</h2>
      <p>
        A Linux server with Node 24 or Podman, a normal user you reach with <code>ssh you@server</code> without a
        password, and systemd. Cardea installs itself there, copies {slug}'s settings without its keys and starts it as
        a service. The keys are typed on the server afterwards; until then it answers nothing. The copy here is not
        changed.
      </p>
      <form className="actions" onSubmit={ask}>
        <input
          className="field"
          aria-label="SSH host"
          placeholder="you@server.example.org"
          value={host}
          disabled={busy}
          onChange={(event) => setHost(event.target.value)}
        />
        <Button type="submit" disabled={busy || host.trim() === ''}>
          {busy ? 'Asking…' : ASK_MOVE}
        </Button>
      </form>
      {problem ? <p role="alert">{problem}</p> : null}
      {approval ? <Waiting approval={approval} /> : null}
      <p className="small muted">
        The copy there leaves the phone number alone until you run <code>cardea where answer</code> on the server. First
        remove the copy here with <code>cardea receptionist remove {slug}</code>, so the two never answer the same
        number.
      </p>
    </section>
  );
}

function Address() {
  return (
    <section className="card" aria-labelledby="where-address">
      <h2 id="where-address">5. The address and its certificate</h2>
      <p>
        Two addresses, never the same one. The phone company sends calls to the public address. This page lives on the
        operator address, which only you reach.
      </p>
      <h3>For calls</h3>
      <PublicAddressHere />
      <h3>For this page</h3>
      <p>This page, from your phone too (Tailscale supplies the certificate; keep Funnel off):</p>
      <Command>cardea operator-address set --provider tailscale</Command>
    </section>
  );
}

function Updates({ slug }: { slug: string }) {
  const { client } = useServices();
  const [host, setHost] = useState('');
  const [check, setCheck] = useState<UpdateCheck>();
  const [approval, setApproval] = useState<PendingApproval>();
  const { busy, problem, run } = useStep();
  const on = host.trim() ? { host: host.trim() } : {};
  const look = () =>
    run(async () => {
      setApproval(undefined);
      const result = await client.call('update.check', on);
      if (result.kind === 'done') setCheck(result.data);
    });
  const ask = () =>
    run(async () => {
      const result = await client.call('update.apply', on);
      if (result.kind === 'pending_approval') setApproval(result.approval);
    });
  return (
    <section className="card" aria-labelledby="where-updates">
      <h2 id="where-updates">6. Updates</h2>
      <p>
        Only a release signed by a trusted key is installed. The databases are backed up first, and any failed step puts
        the old version back. It never restarts during a call or a meeting.
      </p>
      <div className="actions">
        <input
          className="field"
          aria-label="Server (leave empty for this machine)"
          placeholder="this machine, or you@server"
          value={host}
          disabled={busy}
          onChange={(event) => setHost(event.target.value)}
        />
        <Button variant="secondary" onClick={() => void look()} disabled={busy}>
          {CHECK_UPDATES}
        </Button>
      </div>
      {problem ? <p role="alert">{problem}</p> : null}
      {check ? (
        <div className="stack">
          <StatusLine tone={check.newer ? 'warn' : 'ok'}>
            {check.where} runs {check.running}.{' '}
            {check.newer ? `${check.latest} is out.` : 'That is the newest release.'}
          </StatusLine>
          {check.newer ? (
            <Button onClick={() => void ask()} disabled={busy || approval !== undefined}>
              {ASK_UPDATE}
            </Button>
          ) : null}
        </div>
      ) : null}
      {approval ? <Waiting approval={approval} /> : null}
      <p className="small muted">
        To have a server check every hour, or install by itself outside calls and meetings, run on that server{' '}
        <code>cardea update mode notify</code> or <code>cardea update mode auto</code>. {slug} is updated with the rest
        of the install.
      </p>
    </section>
  );
}

function Backup({ slug }: { slug: string }) {
  const { client } = useServices();
  const [to, setTo] = useState('');
  const [approval, setApproval] = useState<PendingApproval>();
  const { busy, problem, run } = useStep();
  const ask = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const folder = to.trim();
    if (!folder) return;
    void run(async () => {
      const result = await client.call('receptionist.backup', { slug, to: folder });
      if (result.kind === 'pending_approval') setApproval(result.approval);
    });
  };
  return (
    <section className="card" aria-labelledby="where-backup">
      <h2 id="where-backup">7. Backup and restore</h2>
      <p>
        A backup holds {slug}'s settings, transcripts and contacts, without its keys and unencrypted: keep it private.
        The folder is on the machine that runs Cardea.
      </p>
      <form className="actions" onSubmit={ask}>
        <input
          className="field"
          aria-label="Backup folder"
          placeholder="A folder on this computer"
          value={to}
          disabled={busy}
          onChange={(event) => setTo(event.target.value)}
        />
        <Button type="submit" variant="secondary" disabled={busy || to.trim() === ''}>
          {busy ? 'Asking…' : ASK_BACKUP}
        </Button>
      </form>
      {problem ? <p role="alert">{problem}</p> : null}
      {approval ? <Waiting approval={approval} /> : null}
      <p>Every night, encrypted, off the server (needs restic there), then restore into an empty home:</p>
      <Command>
        {'cardea storage connect <repository>\ncardea storage backups\ncardea receptionist restore --from <dir>'}
      </Command>
    </section>
  );
}

function StopPaying({ slug }: { slug: string }) {
  return (
    <section className="card" aria-labelledby="where-stop">
      <h2 id="where-stop">8. How to stop paying</h2>
      <ol>
        <li>Keep a copy if you may want it back (step 7), and copy the folder home.</li>
        <li>
          Stop the receptionist; it finishes live calls first:{' '}
          <code>cardea receptionist remove {slug} --backup-to &lt;dir&gt;</code>
        </li>
        <li>
          Give back a rented server, approved at the terminal: <code>cardea host release &lt;id&gt;</code> (add{' '}
          <code>--provider host.vultr</code> and so on). Check the provider's console: billing stops only when the
          server is gone.
        </li>
        <li>Release the phone number in your phone company's console; Cardea does not release numbers.</li>
        <li>Cancel the off-site backup bucket, and delete the model, voice and phone keys at their providers.</li>
      </ol>
    </section>
  );
}

export function WhereItRuns({ slug }: { slug: string }) {
  return (
    <section aria-labelledby="screen-title" className="settings-screen">
      <h1 id="screen-title">{WHERE_TITLE}</h1>
      <p>
        From this computer to a server, in the order to do it. The same steps are in <code>docs/deploy.md</code>, and
        setting up an empty server is in <code>docs/install-server.md</code>. Anything that spends money, moves data or
        enters a key is approved at the terminal.
      </p>
      <ThisComputer />
      <Choose />
      <Prices />
      <Move slug={slug} />
      <MoveAll />
      <Address />
      <section className="card" aria-labelledby="where-check">
        <h2 id="where-check">Check it answers</h2>
        <Command>{`cardea doctor\ncardea status\ncardea try ${slug}`}</Command>
        <p>Then call the number from another phone. The call should show here, under Calls.</p>
      </section>
      <Updates slug={slug} />
      <Backup slug={slug} />
      <StopPaying slug={slug} />
      <p>
        <Link href={SETTINGS_PATH}>Back to Settings</Link>
      </p>
    </section>
  );
}
