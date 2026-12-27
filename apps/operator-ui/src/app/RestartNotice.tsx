// Said on every page while a newer version, installed by pasting the install line again, waits for the
// running Cardea to restart on it (PANT-3605). Cardea never restarts during a live call or meeting, so the
// notice says what it waits for; once nothing is live it restarts by itself and the page reconnects.
import { useEffect, useState } from 'react';
import type { UpdatePending } from '../api/operations';
import { StatusLine } from '../components/StatusLine';
import { useServices } from './services';

/** How often the page asks; a restart waits for a call, so a few seconds late is fine. */
export const RESTART_POLL_MS = 15_000;

export function RestartNotice() {
  const { client } = useServices();
  const [pending, setPending] = useState<UpdatePending | null>(null);

  useEffect(() => {
    let live = true;
    const ask = () =>
      client.call('update.pending', {}).then(
        (result) => {
          if (live) setPending(result.kind === 'done' ? result.data : null);
        },
        () => {
          // No access or no answer (it may be restarting): say nothing.
          if (live) setPending(null);
        },
      );
    void ask();
    const timer = setInterval(() => void ask(), RESTART_POLL_MS);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [client]);

  if (!pending?.pending) return null;
  const version = pending.installed ? `version ${pending.installed}` : 'a new version';
  return (
    <div className="card restart-notice">
      <StatusLine tone="info">
        {pending.reason
          ? `Cardea ${version} is installed. Cardea restarts on it by itself once nothing is live; right now ${pending.reason}.`
          : `Cardea is restarting on ${version}.`}
      </StatusLine>
    </div>
  );
}
