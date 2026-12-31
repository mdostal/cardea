// The signed-out screen (ui-auth-session). The operator runs `cardea ui pair` at the instance's
// terminal and types the eight-character code it prints. The code goes in the JSON body of
// `POST /api/v1/ui/session`, never in the address; the token that comes back is kept in
// `sessionStorage`, or in `localStorage` when "stay signed in on this device" is ticked.
//
// On the computer Cardea runs on there is no code (PANT-3561): the page asks to be let in and is. The code
// screen shows only when the server says no.
import { type FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import { exchangePairingCode, signInHere } from '../api/session';
import { AtATerminal } from '../components/AtATerminal';
import { Button } from '../components/Button';
import { Mark } from '../components/Mark';
import { StatusLine } from '../components/StatusLine';
import { deviceOf, installed } from './InstallHint';

export interface SignInProps {
  /** Called with the new session; the caller keeps it (`BrowserSession.signedIn`). */
  onSignedIn(record: { token: string; id: string; expires_at: string }, remember: boolean): void;
  fetch?: typeof fetch;
  /** On the computer itself: let in at once (`now`), or on a press after signing out (`ask`). */
  here?: 'now' | 'ask';
  /** This address serves several companies, and one code opens them all (s51). */
  door?: boolean;
}

/** One code for every company of this address. On an iPhone the app and Safari are two devices, so the app comes first. */
function DoorCode() {
  return (
    <>
      {deviceOf() === 'iphone' && !installed() ? (
        <StatusLine tone="info">
          On an iPhone, first add Cardea to the Home Screen: the Share button, then "Add to Home Screen". Then type the
          code in that app, because the app and Safari sign in separately.
        </StatusLine>
      ) : null}
      <p className="muted">
        One code opens all your companies on this device. It is made on the computer Cardea runs on and works once.
      </p>
      <AtATerminal command="cardea door code">
        <p className="small muted">On that computer.</p>
      </AtATerminal>
    </>
  );
}

export function SignIn({ onSignedIn, fetch: doFetch, here, door = false }: SignInProps) {
  const [way, setWay] = useState<'opening' | 'ask' | 'code'>(
    here === 'now' ? 'opening' : here === 'ask' ? 'ask' : 'code',
  );
  const [code, setCode] = useState('');
  const [device, setDevice] = useState('');
  const [remember, setRemember] = useState(door);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  const open = useCallback(async () => {
    setWay('opening');
    const result = await signInHere({ installed: installed() }, doFetch);
    if (result.ok) onSignedIn(result.record, true);
    else setWay('code');
  }, [doFetch, onSignedIn]);

  const box = useRef<HTMLInputElement>(null);
  const asked = useRef(false);
  useEffect(() => {
    if (here !== 'now' || asked.current) return;
    asked.current = true;
    void open();
  }, [here, open]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || code.trim() === '') return;
    setBusy(true);
    setFailure(null);
    const result = await exchangePairingCode({ code, device, remember, installed: installed() }, doFetch);
    setBusy(false);
    if (!result.ok) {
      setFailure(result.message);
      box.current?.focus();
      return;
    }
    setCode('');
    onSignedIn(result.record, remember);
  };

  if (way !== 'code') {
    return (
      <main className="shell-main sign-in">
        <section aria-labelledby="screen-title" className="card">
          <p className="brand">
            <Mark />
            Cardea
          </p>
          <h1 id="screen-title">{way === 'opening' ? 'Opening Cardea' : 'You are signed out'}</h1>
          {way === 'opening' ? (
            <StatusLine tone="info">One moment.</StatusLine>
          ) : (
            <div className="actions">
              <Button onClick={() => void open()}>Open Cardea</Button>
            </div>
          )}
        </section>
      </main>
    );
  }

  return (
    <main className="shell-main sign-in">
      <section aria-labelledby="screen-title" className="card">
        <p className="brand">
          <Mark />
          Cardea
        </p>
        <h1 id="screen-title">Sign in</h1>
        {door ? (
          <DoorCode />
        ) : (
          <>
            <p className="muted">
              This browser is not on the computer that runs Cardea, or Cardea was set to ask for a code everywhere. On
              that computer, open Cardea, go to Devices and press Add a device. Type the code it shows here. A code
              works once, for thirty minutes.
            </p>
            <AtATerminal command="cardea ui pair">
              <p className="small muted">A computer without a browser, such as a server, shows a code this way.</p>
            </AtATerminal>
          </>
        )}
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
            ref={box}
            aria-invalid={failure ? true : undefined}
            aria-describedby={failure ? 'code-problem' : undefined}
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
                {door ? 'Until you have not used it for 30 days.' : 'For 30 days.'} Leave it off on a shared device: you
                are then signed out after 12 hours or when the tab closes.
              </small>
            </span>
          </label>
          {failure ? (
            <StatusLine tone="bad" id="code-problem">
              {failure}
            </StatusLine>
          ) : null}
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
