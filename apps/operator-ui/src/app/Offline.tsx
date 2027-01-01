// The offline screen (S12.02). The service worker keeps only the app shell, so an installed Cardea
// opens with no network but has nothing of the install to show: no call, message or event is ever
// kept on the device. The screen names the install the app belongs to by its address (an install has
// no other name the app could know without asking it), says why nothing is shown, and tries again.
//
// It is a modal dialog over the app rather than a replacement for it, so a page that was open (a
// half-typed line, a wizard step) is still there when the install answers again.
import { useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { atDoor } from '../api/place';
import { Button } from '../components/Button';
import { Mark } from '../components/Mark';
import type { Reachability } from './reachability';

export interface OfflineScreenProps {
  /** The install's address as this browser reaches it, such as `127.0.0.1:8752`. */
  host: string;
  onRetry(): void;
  busy?: boolean;
}

/** What the screen says; a component of its own so it renders without a browser. */
export function OfflineScreen({ host, onRetry, busy = false }: OfflineScreenProps) {
  return (
    <div className="offline-body">
      <Mark />
      <h1 className="offline-title">Offline</h1>
      <p>
        This Cardea app belongs to the {atDoor() ? 'computer' : 'install'} at{' '}
        <strong className="mono offline-host">{host}</strong>. It cannot reach
        {atDoor() ? 'it' : 'that install'} right now.
      </p>
      <p>
        Calls, messages and approvals are never kept on this device, so there is nothing to show until
        {atDoor() ? ' it' : ' the install'} answers.{' '}
        {/^(localhost|127\.0\.0\.1|\[::1\])(:|$)/.test(host)
          ? 'This address works on this machine only. On a phone, use the private HTTPS address from setup.'
          : 'Reconnect to the private network for this address.'}
      </p>
      <p className="small muted">It tries again by itself every few seconds.</p>
      <Button onClick={onRetry} disabled={busy}>
        {busy ? 'Trying…' : 'Try again'}
      </Button>
    </div>
  );
}

/** Shows the offline screen over the app while the install cannot be reached. */
export function OfflineGate({ reachability, host }: { reachability: Reachability; host: string }) {
  const offline = useSyncExternalStore(reachability.subscribe, reachability.offline, () => false);
  const ref = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false);

  useLayoutEffect(() => {
    const dialog = ref.current;
    if (!offline || !dialog || dialog.open) return;
    dialog.showModal();
    return () => dialog.close();
  }, [offline]);

  if (!offline) return null;
  const retry = () => {
    setBusy(true);
    void reachability.check().finally(() => setBusy(false));
  };
  return (
    <dialog
      ref={ref}
      className="offline"
      aria-label="Offline"
      data-offline="true"
      // Escape does not hide it: the app behind it cannot work until the install answers.
      onCancel={(event) => event.preventDefault()}
    >
      <OfflineScreen host={host} onRetry={retry} busy={busy} />
    </dialog>
  );
}
