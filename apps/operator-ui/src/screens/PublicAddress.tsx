// The public address the phone company sends calls to (PANT-2886, D45), asked for on the page: type a name you own,
// approve it here, make the DNS record it shows, and check. Calls use the address only once it answers. This page
// itself is never on it. Without a domain there is a free address that stays the same, through Tailscale (PANT-4118).
import { type FormEvent, useCallback, useEffect, useState } from 'react';
import type { PendingApproval } from '../api/client';
import type { PublicAddressView } from '../api/operations';
import { ApproveHere } from '../app/ApproveHere';
import { useServices } from '../app/services';
import { Button } from '../components/Button';
import { Failed, Loading } from '../components/Loading';
import { StatusLine } from '../components/StatusLine';
import { useStep, words } from './step';

export const ADDRESS_LABEL = 'Name for the public address';
export const USE_NAME = 'Use this name';
export const USE_FIXED = 'Use the fixed free address';
export const CHECK_ADDRESS = 'Check again';

/** What the install answers calls on, loaded once and again after each step. */
export function usePublicAddress() {
  const { client } = useServices();
  const [address, setAddress] = useState<PublicAddressView | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const load = useCallback(() => {
    setFailed(null);
    client.call('public_address.show', {}).then(
      (result) => {
        if (result.kind === 'done') setAddress(result.data);
      },
      (error) => setFailed(words(error)),
    );
  }, [client]);
  useEffect(load, [load]);
  return { address, setAddress, failed, load };
}

function Record({ address }: { address: PublicAddressView }) {
  if (address.records.length === 0) return null;
  return (
    <>
      <p>Where you manage the domain, make {address.records.length === 1 ? 'this DNS record' : 'these DNS records'}:</p>
      <div className="table-scroll">
        <table>
          <thead>
            <tr>
              <th scope="col">Type</th>
              <th scope="col">Name</th>
              <th scope="col">Value</th>
            </tr>
          </thead>
          <tbody>
            {address.records.map((one) => (
              <tr key={`${one.type}-${one.value}`}>
                <td>{one.type}</td>
                <td>
                  <code>{one.name}</code>
                </td>
                <td>
                  <code>{one.value}</code>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="small muted">
        If your DNS service offers to pass visitors through itself (a proxy), leave that off. The certificate is made by
        itself once the record points here.
      </p>
    </>
  );
}

export function PublicAddress({
  address,
  onAddress,
}: {
  address: PublicAddressView;
  onAddress(address: PublicAddressView): void;
}) {
  const { client } = useServices();
  const [name, setName] = useState('');
  const [approval, setApproval] = useState<PendingApproval | null>(null);
  const { busy, problem, run } = useStep();
  const ask = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const typed = name.trim();
    if (!typed) return;
    void run(async () => {
      const result = await client.call('public_address.set', { address: typed });
      if (result.kind === 'pending_approval') setApproval(result.approval);
    });
  };
  const askFixed = () =>
    run(async () => {
      const result = await client.call('public_address.fixed', {});
      if (result.kind === 'pending_approval') setApproval(result.approval);
    });
  const check = () =>
    run(async () => {
      const result = await client.call('public_address.check', {});
      if (result.kind === 'done') onAddress(result.data);
    });
  const answers = address.state === 'answers';
  const underWay = address.state === 'open_link' || address.state === 'not_ready';
  const checked = underWay || address.wanted !== null || (address.url !== null && address.state !== 'quick_tunnel');
  return (
    <div className="stack">
      {address.lines.map((line) => (
        <StatusLine key={line} tone={answers ? 'ok' : 'warn'} still>
          {line}
        </StatusLine>
      ))}
      {address.link ? (
        <p>
          <a href={address.link} target="_blank" rel="noreferrer noopener">
            Open Tailscale
          </a>{' '}
          and follow it, then press {CHECK_ADDRESS}.
        </p>
      ) : null}
      {answers ? null : <Record address={address} />}
      {problem ? <StatusLine tone="bad">{problem}</StatusLine> : null}
      {checked ? (
        <div className="actions">
          <Button variant={answers ? 'secondary' : 'primary'} disabled={busy} onClick={() => void check()}>
            {busy ? 'Checking...' : CHECK_ADDRESS}
          </Button>
        </div>
      ) : null}
      {approval ? (
        <ApproveHere
          id={approval.id}
          onApproved={(data) => {
            setApproval(null);
            setName('');
            onAddress(data as PublicAddressView);
          }}
          onRefused={() => setApproval(null)}
        />
      ) : (
        <form className="actions" onSubmit={ask}>
          <input
            className="field"
            aria-label={ADDRESS_LABEL}
            placeholder="calls.example.org"
            autoComplete="off"
            spellCheck={false}
            value={name}
            disabled={busy}
            onChange={(event) => setName(event.target.value)}
          />
          <Button type="submit" variant={checked ? 'secondary' : 'primary'} disabled={busy || name.trim() === ''}>
            {USE_NAME}
          </Button>
        </form>
      )}
      {approval || checked ? null : (
        <div className="stack">
          <p>
            <strong>No domain?</strong> Use a free address that stays the same. It goes through Tailscale and needs a
            free account there once.
          </p>
          <div className="actions">
            <Button variant="secondary" disabled={busy} onClick={() => void askFixed()}>
              {USE_FIXED}
            </Button>
          </div>
        </div>
      )}
      <p className="small muted">
        Any name under a domain you own works, such as <code>calls.</code> in front of it. Only the phone company's
        calls are served there, never this page.
      </p>
    </div>
  );
}

/** The same on Settings, "Where it runs", loading by itself. */
export function PublicAddressHere() {
  const { address, setAddress, failed, load } = usePublicAddress();
  if (failed) return <Failed retry={load}>{failed}</Failed>;
  return address ? (
    <PublicAddress address={address} onAddress={setAddress} />
  ) : (
    <Loading what="the public address" lines={1} />
  );
}
