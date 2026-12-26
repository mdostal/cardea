// The signed-out screen (ui-auth-session). The operator runs `cardea ui pair` at the instance's
// terminal and types the eight-character code it prints. The code goes in the JSON body of
// `POST /api/v1/ui/session`, never in the address; the token that comes back is kept in
// `sessionStorage`, or in `localStorage` when "stay signed in on this device" is ticked.
import { type FormEvent, useState } from 'react';
import { exchangePairingCode } from '../api/session';
import { Button } from '../components/Button';
import { Mark } from '../components/Mark';
import { StatusLine } from '../components/StatusLine';
import { installed } from './InstallHint';

export interface SignInProps {
  /** Called with the new session; the caller keeps it (`BrowserSession.signedIn`). */
  onSignedIn(record: { token: string; id: string; expires_at: string }, remember: boolean): void;
  fetch?: typeof fetch;
}

export function SignIn({ onSignedIn, fetch: doFetch }: SignInProps) {
  const [code, setCode] = useState('');
  const [device, setDevice] = useState('');
  const [remember, setRemember] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || code.trim() === '') return;
    setBusy(true);
    setFailure(null);
    const result = await exchangePairingCode({ code, device, remember, installed: installed() }, doFetch);
    setBusy(false);
    if (!result.ok) {
      setFailure(result.message);
      return;
    }
    setCode('');
    onSignedIn(result.record, remember);
  };

  return (
    <main className="shell-main sign-in">
      <section aria-labelledby="screen-title" className="card">
        <p className="brand">
          <Mark />
          Cardea
        </p>
        <h1 id="screen-title">Sign in</h1>
        <p className="muted">
          At the terminal of this Cardea, run <code>cardea ui pair</code> and type the code it prints. A code works
          once, for thirty minutes. On a new install, <code>cardea setup browser</code> starts Cardea and prints the
          first code.
        </p>
        <form onSubmit={submit} noValidate>
          <label className="lbl" htmlFor="pairing-code">
            Pairing code
          </label>
          <input
            id="pairing-code"
            className="field"
            name="code"
            autoComplete="one-time-code"
            autoCapitalize="characters"
            spellCheck={false}
            maxLength={32}
            placeholder="ABCD-EFGH"
            value={code}
            onChange={(event) => setCode(event.target.value)}
          />
          <label className="lbl" htmlFor="device-label">
            A name for this browser (optional)
          </label>
          <input
            id="device-label"
            className="field"
            name="device"
            autoComplete="off"
            maxLength={64}
            placeholder="For example: work laptop"
            aria-describedby="device-hint"
            value={device}
            onChange={(event) => setDevice(event.target.value)}
          />
          <small id="device-hint" className="muted">
            Only so you can tell your browsers apart under Devices later. You can leave it empty.
          </small>
          <label className="opt">
            <input type="checkbox" checked={remember} onChange={(event) => setRemember(event.target.checked)} />
            <span>
              Stay signed in on this device
              <small>
                For 30 days. Leave it off on a shared device: you are then signed out after 12 hours or when the tab
                closes.
              </small>
            </span>
          </label>
          {failure ? <StatusLine tone="bad">{failure}</StatusLine> : null}
          <div className="actions">
            <Button type="submit" disabled={busy || code.trim() === ''}>
              {busy ? 'Signing in…' : 'Sign in'}
            </Button>
          </div>
        </form>
      </section>
    </main>
  );
}
