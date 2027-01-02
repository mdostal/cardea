// Settings, "Where it runs" (PANT-3529): the steps of docs/deploy.md in the browser, from this computer to a
// server. What Cardea does itself has a button: start at boot, check for a new release, show server prices
// (OVH US and Vultr, which need no key), and ask to move a receptionist, install an update or back it up. Those
// three only store a pending approval, decided at a terminal on purpose (D41). Renting and giving back a server
// take the provider's keys, so no page does them; their commands sit under a closed "At a terminal" line (PANT-3649).
import { type FormEvent, type ReactNode, useCallback, useEffect, useState } from 'react';
import { Link } from 'wouter';
import { OperationError, type PendingApproval } from '../api/client';
import type { HostOffer, ServiceKind, UpdateCheck, WhereShown } from '../api/operations';
import { useServices } from '../app/services';
import { AtATerminal } from '../components/AtATerminal';
import { Button } from '../components/Button';
import { Failed, Loading } from '../components/Loading';
import { StatusLine } from '../components/StatusLine';
import { APPROVALS_PATH, WAITING } from '../wizard/Review';
import { PrivateAddressHere } from './PrivateAddress';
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

/** The providers whose prices are shown without an account; the others need a key, typed at a terminal on purpose. */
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

/** A kept command: what no page does here, closed under "At a terminal" (PANT-3649, docs/operator-ui.md). */
function Command({ children, note }: { children: string; note?: ReactNode }) {
  return <AtATerminal command={children.split('\n')}>{note}</AtATerminal>;
}

/** One step of the way to a server, closed until it is wanted: the page is a list to pick from, not a manual. */
function Step({ id, title, about, children }: { id: string; title: string; about: string; children: ReactNode }) {
  return (
    <details className="card where-step" id={id}>
      <summary>
        <h2 id={`${id}-title`}>{title}</h2>
        <span className="small muted">{about}</span>
      </summary>
      {children}
    </details>
  );
}

/** A change asked for from the browser: it is decided at a terminal on purpose. */
function Waiting({ approval }: { approval: PendingApproval }) {
  return (
    <div className="stack">
      <StatusLine tone="warn">
        {WAITING}: {approval.summary}
      </StatusLine>
      <p className="small">
        This change is decided at a terminal on purpose, so no page approves it. It is listed under{' '}
        <Link href={APPROVALS_PATH}>pending approvals</Link>.
      </p>
      <Command>{`cardea approve ${approval.id}`}</Command>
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
          <p>To answer here again, stop the other one first. Answering again is decided at a terminal on purpose.</p>
          <Command>cardea where answer</Command>
        </>
      ) : null}
      {!shown.moved && shown.held.length > 0 ? (
        <>
          <StatusLine tone="warn">
            This is a copy, so it leaves the phone numbers of {shown.held.join(', ')} alone.
          </StatusLine>
          <p>When the other copy has stopped, it can answer here. That is decided at a terminal on purpose.</p>
          <Command>cardea where answer</Command>
        </>
      ) : null}
      {shown.keys.length > 0 ? (
        <div>
          <p>Keys never travel. Paste these again, each where it is used:</p>
          <ul aria-label="Keys to paste again">
            {shown.keys.map((key) => (
              <li key={`${key.receptionist}-${key.adapter}-${key.name}`}>
                {key.receptionist === '_install' ? 'Every receptionist' : key.receptionist}: <code>{key.name}</code> for{' '}
                {key.adapter}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {shown.server ? (
        <>
          <p>
            This is a server, and this page is not on the internet. On your own computer, keep a tunnel to it open, then
            open <code>{shown.server.open}</code>. No page can open the tunnel.
          </p>
          <Command>{shown.server.tunnel}</Command>
        </>
      ) : null}
    </>
  );
}

function MoveAll() {
  return (
    <Step id="where-all" title="Move everything at once" about="All receptionists, there or back again.">
      <p>
        All receptionists with their names, knowledge, contacts, numbers and settings, there or back again. Keys stay
        behind: the other side lists which to paste. This install stops answering when it is packed. Moving an install
        is decided at a terminal on purpose, so no page does it: pack it on this machine, copy the folder it names to
        the other machine, and unpack it there.
      </p>
      <Command
        note={<p className="small muted">A server set up with docs/install-server.md unpacks with cardea-server.</p>}
      >
        {'cardea where pack --to <private folder>\ncardea where unpack --from <folder>\ncardea-server unpack'}
      </Command>
      <p className="small muted">The folder holds callers' data, so delete it on both sides afterwards.</p>
    </Step>
  );
}

const SERVICE_KINDS: readonly { id: ServiceKind; title: string; about: string }[] = [
  { id: 'systemd', title: 'systemd', about: 'The usual way on Linux.' },
  { id: 'podman', title: 'podman', about: 'In a container, apart from the rest of the computer.' },
];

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
      <h2 id="where-here">This computer</h2>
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
      <p>Let Cardea start with the computer, and it answers calls while you are away.</p>
      <div className="actions">
        <Button onClick={() => void install()} disabled={busy}>
          {busy ? 'Installing…' : START_AT_BOOT}
        </Button>
      </div>
      {problem ? <p role="alert">{problem}</p> : null}
      <Lines lines={lines} />
      <details>
        <summary className="small">How it runs in the background</summary>
        <fieldset disabled={busy} className="stack">
          <legend className="sr-only">How the service runs</legend>
          {SERVICE_KINDS.map(({ id, title, about }) => (
            <label key={id} className="choice">
              <input type="radio" name="service-kind" checked={kind === id} onChange={() => setKind(id)} />
              <span>
                <strong>{title}</strong>
                <span className="small muted"> {about}</span>
              </span>
            </label>
          ))}
        </fieldset>
        <p className="small muted">
          A Mac has no service here: keep Cardea open there instead. If it says your user does not linger, the service
          runs only while you are logged in, and the fix it names is made on that computer. No page removes the service.
        </p>
        <Command>cardea where service remove</Command>
      </details>
    </section>
  );
}

function Choose() {
  return (
    <Step id="where-choose" title="Compare the places it can run" about="Sizes and rough monthly costs.">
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
        runs: see <Link href={VOICES_PATH}>How it runs</Link>.
      </p>
    </Step>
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
    <Step id="where-rent" title="Rent a server" about="See the prices now; nothing is ordered.">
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
        Renting spends money and takes the provider's keys, so it is decided at a terminal on purpose and no page rents
        a server. OVH US orders, logs in, installs and names the server's web address for you. For Hetzner, Vultr,
        DigitalOcean or IONOS, rent it, then move the receptionist to it with Ask to move it.
      </p>
      <Command note={<p className="small muted">OVH US:</p>}>
        {
          'cardea host quote --region US-EAST-VA\ncardea host rent <slug> --region US-EAST-VA --monthly-usd <price> --address <web name>\ncardea approve <id>'
        }
      </Command>
      <Command
        note={
          <p className="small muted">
            Vultr, and the others alike. Hetzner, DigitalOcean and IONOS need a key even for the quote; Hetzner takes
            --ssh-id in place of your public key file.
          </p>
        }
      >
        {
          'cardea host quote --provider host.vultr --json\ncardea host rent <slug> --provider host.vultr --region ewr --plan <plan> --monthly-usd <price> --public-key-file <file>\ncardea approve <id>'
        }
      </Command>
    </Step>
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
    <Step id="where-move" title="Move this receptionist to a server" about="To a Linux server you can reach.">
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
        The copy there leaves the phone number alone until it is told to answer on the server. First remove the copy
        here, so the two never answer the same number. Both are decided at a terminal on purpose.
      </p>
      <Command>{`cardea receptionist remove ${slug}\ncardea where answer`}</Command>
    </Step>
  );
}

function Address() {
  return (
    <Step id="where-address" title="Its address" about="Where calls arrive, and where you open this page.">
      <p>
        Two addresses, never the same one. The phone company sends calls to the public address. This page lives on the
        operator address, which only you reach.
      </p>
      <h3>For calls</h3>
      <PublicAddressHere />
      <h3>For this page</h3>
      <PrivateAddressHere />
    </Step>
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
    <Step id="where-updates" title="Updates" about="See whether a newer Cardea is out.">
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
        A server can check every hour, or install by itself outside calls and meetings. That is set on the server, at a
        terminal on purpose. {slug} is updated with the rest of the install.
      </p>
      <Command>{'cardea update mode notify\ncardea update mode auto'}</Command>
    </Step>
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
    <Step id="where-backup" title="Backup and restore" about="A copy you keep.">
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
      <p>
        Every night, encrypted, to a place away from this machine (needs restic there). It takes the keys of that place,
        so it is set up at a terminal. Pick one and put your own names in:
      </p>
      <Command>
        {
          '# Google Cloud Storage\ncardea storage connect gs:<bucket>:/cardea\n# Google Drive, once rclone config knows it as gdrive\ncardea storage connect rclone:gdrive:cardea\n# Backblaze B2 or another bucket\ncardea storage connect s3:https://<endpoint>/<bucket>/cardea'
        }
      </Command>
      <p>Then look at the backups, and restore one into an empty home:</p>
      <Command>{'cardea storage backups\ncardea receptionist restore --from <dir>'}</Command>
    </Step>
  );
}

function StopPaying({ slug }: { slug: string }) {
  return (
    <Step id="where-stop" title="How to stop paying" about="Give back the server, the number and the keys.">
      <ol>
        <li>Keep a copy if you may want it back, and copy the folder home.</li>
        <li>
          Stop the receptionist; it finishes live calls first. Removing one is decided at a terminal on purpose.
          <Command>{`cardea receptionist remove ${slug} --backup-to <dir>`}</Command>
        </li>
        <li>
          Give back a rented server. That takes the provider's keys, so no page does it. Check the provider's console:
          billing stops only when the server is gone.
          <Command note={<p className="small muted">Add --provider host.vultr and so on.</p>}>
            {'cardea host release <id>'}
          </Command>
        </li>
        <li>Release the phone number in your phone company's console; Cardea does not release numbers.</li>
        <li>Cancel the off-site backup bucket, and delete the model, voice and phone keys at their providers.</li>
      </ol>
    </Step>
  );
}

export function WhereItRuns({ slug }: { slug: string }) {
  return (
    <section aria-labelledby="screen-title" className="settings-screen">
      <p className="back">
        <Link href={SETTINGS_PATH}>Back to Settings</Link>
      </p>
      <h1 id="screen-title">{WHERE_TITLE}</h1>
      <p>It runs on this computer now. Open a step when you want it on a server that is always on.</p>
      <ThisComputer />
      <Choose />
      <Prices />
      <Move slug={slug} />
      <MoveAll />
      <Address />
      <Step id="where-check" title="Check that it answers" about="One test call.">
        <p>Call the number from another phone. The call shows under Conversations.</p>
        <Command>{`cardea doctor\ncardea status\ncardea try ${slug}`}</Command>
      </Step>
      <Updates slug={slug} />
      <Backup slug={slug} />
      <StopPaying slug={slug} />
    </section>
  );
}
