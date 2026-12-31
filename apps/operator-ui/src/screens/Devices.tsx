// The signed-in browsers (ui-auth-session): `ui.sessions.list` with a "Sign out" button on each,
// which calls `ui.sessions.revoke` after the operator confirms the exact text. A revoked browser is
// refused on its next request, and its push subscription is deleted with it. Revoking this browser's
// own session signs it out here too. A phone is one more browser (s12-phone-pairing, D92).
//
// This browser's own card has a push switch (s12-push): on, it asks for notification permission,
// subscribes with the install's key and stores the subscription with this session; off, it drops it.
import { useCallback, useEffect, useState } from 'react';
import { OperationError } from '../api/client';
import type { UiSessionSummary } from '../api/operations';
import type { BrowserSession } from '../api/session';
import { useNameOf } from '../app/receptionists';
import { useServices } from '../app/services';
import { Button } from '../components/Button';
import { ConfirmButton } from '../components/ConfirmButton';
import { EmptyState } from '../components/EmptyState';
import { StatusLine } from '../components/StatusLine';
import { askPermission } from '../notify/permission';
import { keyBytes, pushUnavailable, subscriptionInput } from '../notify/push';
import { AddDevice } from './AddDevice';
import { SharedDevices } from './SharedDevices';

export const DEVICES_PATH = '/devices';

function day(iso: string): string {
  const at = new Date(iso);
  return Number.isNaN(at.getTime()) ? iso : at.toLocaleString();
}

export function Devices() {
  const { door } = useServices();
  return door ? <SharedDevices door={door} /> : <OwnDevices />;
}

function OwnDevices() {
  const { client, session } = useServices();
  const nameOf = useNameOf();
  const [sessions, setSessions] = useState<readonly UiSessionSummary[] | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const own = (session as Partial<BrowserSession>).id?.() ?? null;

  const load = useCallback(async () => {
    try {
      const result = await client.call('ui.sessions.list', {});
      if (result.kind === 'done') setSessions(result.data.sessions);
      setFailure(null);
    } catch (error) {
      setFailure(error instanceof OperationError ? error.message : 'The device list did not load.');
    }
  }, [client]);

  useEffect(() => {
    void load();
  }, [load]);

  const [pushBusy, setPushBusy] = useState(false);
  const setPush = async (on: boolean) => {
    const unavailable = pushUnavailable();
    if (unavailable) {
      setFailure(unavailable);
      return;
    }
    setPushBusy(true);
    try {
      const registration = await navigator.serviceWorker.ready;
      const current = await registration.pushManager.getSubscription();
      if (on) {
        if ((await askPermission()) !== 'granted') {
          setFailure('Notifications are blocked for this page in the browser settings.');
          return;
        }
        const key = await client.call('ui.push.key', {});
        if (key.kind !== 'done') return;
        const subscription =
          current ??
          (await registration.pushManager.subscribe({
            userVisibleOnly: true,
            applicationServerKey: keyBytes(key.data.public_key),
          }));
        const input = subscriptionInput(subscription);
        if (input === null) {
          setFailure('This browser gave no push keys.');
          return;
        }
        await client.call('ui.push.subscribe', input);
      } else {
        await current?.unsubscribe();
        await client.call('ui.push.unsubscribe', {});
      }
      await load();
    } catch (error) {
      setFailure(error instanceof OperationError ? error.message : 'Changing push for this browser did not work.');
    } finally {
      setPushBusy(false);
    }
  };

  const revoke = (id: string) => async (confirm: (text: string) => Promise<boolean>) => {
    try {
      await client.call('ui.sessions.revoke', { id }, { confirm });
    } catch (error) {
      if (error instanceof OperationError && error.code === 'confirm_declined') return;
      setFailure(error instanceof OperationError ? error.message : 'Signing that device out did not work.');
      return;
    }
    if (id === own) session.clear();
    else await load();
  };

  return (
    <section aria-labelledby="screen-title">
      <h1 id="screen-title">Devices</h1>
      <p className="muted">
        The browsers and phones signed in to this Cardea. Sign one out and it is refused on its next request.
      </p>
      <AddDevice onClose={() => void load()} />
      {failure ? <StatusLine tone="bad">{failure}</StatusLine> : null}
      {sessions === null ? null : sessions.length === 0 ? (
        <EmptyState title="No browsers signed in" />
      ) : (
        <ul className="devices">
          {sessions.map((s) => (
            <li key={s.id} className="card" aria-label={s.device}>
              <h2>
                {s.device}
                {s.id === own ? <span className="small muted"> (this browser)</span> : null}
              </h2>
              <p className="small muted">
                {s.id} · signed in {day(s.created_at)} · until {day(s.expires_at)}
              </p>
              <p className="small">
                {s.via === 'door'
                  ? 'Signed in at the address of all your companies'
                  : s.installed
                    ? 'Installed app'
                    : 'Browser tab'}{' '}
                · {s.push ? 'Notifications on' : 'No notifications'}
              </p>
              <p className="small">Receptionists: {s.receptionists.map(nameOf).join(', ') || 'none'}</p>
              {s.id === own ? (
                <Button variant="secondary" disabled={pushBusy} onClick={() => setPush(!s.push)}>
                  {s.push ? 'Turn push off' : 'Turn push on'}
                </Button>
              ) : null}
              <ConfirmButton label="Sign out" variant="danger" run={revoke(s.id)} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
