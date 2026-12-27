// The private https address your own phone and computers open this page on (PANT-3606, D92): Tailscale, or an https address
// you already run. Asked for here and approved in place; Cardea checks it reaches this page before it is kept.
import { type FormEvent, useCallback, useEffect, useState } from 'react';
import type { PendingApproval } from '../api/client';
import type { OperatorAddressView } from '../api/operations';
import { ApproveHere } from '../app/ApproveHere';
import { useServices } from '../app/services';
import { Button } from '../components/Button';
import { Failed, Loading } from '../components/Loading';
import { StatusLine } from '../components/StatusLine';
import { useStep, words } from './step';

export const USE_TAILSCALE = 'Use Tailscale';
export const OWN_ADDRESS = 'Your own https address';

/** Asks for the address. `onSet` runs once a person approved it here and it answered. */
export function PrivateAddress({ onSet }: { onSet(): void }) {
  const { client } = useServices();
  const [url, setUrl] = useState('');
  const [approval, setApproval] = useState<PendingApproval | null>(null);
  const { busy, problem, run } = useStep();
  const ask = (input: { provider: 'tailscale' } | { provider: 'own_url'; url: string }) =>
    run(async () => {
      const result = await client.call('operator_address.set', input);
      if (result.kind === 'pending_approval') setApproval(result.approval);
      else if (result.kind === 'done') onSet();
    });
  const own = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (url.trim()) void ask({ provider: 'own_url', url: url.trim() });
  };
  if (approval) {
    return (
      <ApproveHere
        id={approval.id}
        onApproved={() => {
          setApproval(null);
          onSet();
        }}
        onRefused={() => setApproval(null)}
      />
    );
  }
  return (
    <div className="stack">
      <p>
        Tailscale is a free app that connects your own devices privately. Only devices in your Tailscale account can
        reach Cardea through it.
      </p>
      <ol>
        <li>
          Install it on this computer and on your phone from{' '}
          <a href="https://tailscale.com/download" target="_blank" rel="noreferrer noopener">
            tailscale.com/download
          </a>
          , and sign in to the same account on both.
        </li>
        <li>
          Turn on HTTPS Certificates on{' '}
          <a href="https://login.tailscale.com/admin/dns" target="_blank" rel="noreferrer noopener">
            its DNS page
          </a>
          . Your computer's Tailscale name then appears in a public list of certificates.
        </li>
        <li>Press the button.</li>
      </ol>
      {problem ? <StatusLine tone="bad">{problem}</StatusLine> : null}
      <div className="actions">
        <Button disabled={busy} onClick={() => void ask({ provider: 'tailscale' })}>
          {USE_TAILSCALE}
        </Button>
      </div>
      <details>
        <summary className="small">I already run my own https address</summary>
        <form className="actions" onSubmit={own}>
          <input
            className="field"
            type="url"
            aria-label={OWN_ADDRESS}
            placeholder="https://desk.home.example"
            autoComplete="off"
            value={url}
            disabled={busy}
            onChange={(event) => setUrl(event.target.value)}
          />
          <Button type="submit" variant="secondary" disabled={busy || url.trim() === ''}>
            Use this address
          </Button>
        </form>
        <p className="small muted">
          It must lead to this page on your own network. An address on the internet is refused.
        </p>
      </details>
    </div>
  );
}

/** The same on Settings, "Where it runs": what is set now, or how to set it. */
export function PrivateAddressHere() {
  const { client } = useServices();
  const [view, setView] = useState<OperatorAddressView | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const load = useCallback(() => {
    setFailed(null);
    client.call('operator_address.get', {}).then(
      (result) => {
        if (result.kind === 'done') setView(result.data);
      },
      (error) => setFailed(words(error)),
    );
  }, [client]);
  useEffect(load, [load]);
  if (failed) return <Failed retry={load}>{failed}</Failed>;
  if (view === null) return <Loading what="the private address" lines={1} />;
  if (view.url === null) return <PrivateAddress onSet={load} />;
  return (
    <p>
      Your own devices open this page on <strong>{view.url}/ui/</strong>. Add one under Devices.
    </p>
  );
}
