// The in-page alert, which always works: while a call is in progress on the selected receptionist,
// an accent banner sits above the screen and the tab title says so. It reads the event stream for
// the selected receptionist only, and only the event type, session id and time; caller text is
// never read. Notifications and the tone come from `call-start.ts`.
import { useEffect, useState } from 'react';
import { Link, useLocation } from 'wouter';
import { useSelection, useServices } from '../app/services';
import { Button } from '../components/Button';
import { createCallWatch, playTone, showCallNotification } from './call-start';
import { toneEnabled } from './permission';

export const LIVE_PATH = '/live';
export const ALERT_TITLE_PREFIX = 'Call started · ';

/** Message the service worker posts when the operator clicks a notification it showed. */
const OPEN_LIVE = 'cardea:open-live';

export function CallAlerts() {
  const { openStream } = useServices();
  const { slug } = useSelection();
  const [, navigate] = useLocation();
  const [active, setActive] = useState<string[]>([]);
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(new Set());

  useEffect(() => {
    if (!slug) return;
    const watch = createCallWatch();
    const openLive = () => navigate(LIVE_PATH);
    const handle = openStream({
      slug,
      onEvent(event) {
        const change = watch.observe(event);
        if (!change) return;
        setActive(watch.active());
        if (change.kind !== 'started' || !change.fresh) return;
        showCallNotification({ slug, sessionId: change.sessionId, onOpen: openLive });
        if (toneEnabled()) playTone();
      },
    });
    return () => {
      handle.close();
      setActive([]);
      setDismissed(new Set());
    };
  }, [slug, openStream, navigate]);

  useEffect(() => {
    const worker = navigator.serviceWorker;
    if (!worker) return;
    const onMessage = (message: MessageEvent) => {
      if (message.data?.type === OPEN_LIVE) navigate(LIVE_PATH);
    };
    worker.addEventListener('message', onMessage);
    return () => worker.removeEventListener('message', onMessage);
  }, [navigate]);

  const shown = active.filter((id) => !dismissed.has(id));

  useEffect(() => {
    if (shown.length === 0) return;
    const before = document.title;
    document.title = `${ALERT_TITLE_PREFIX}${before}`;
    return () => {
      document.title = before;
    };
  }, [shown.length]);

  if (shown.length === 0 || !slug) return null;
  return (
    <div className="call-alert" role="alert">
      <p>
        <strong>{shown.length === 1 ? 'A call has started' : `${shown.length} calls in progress`}</strong> on {slug}.
      </p>
      <Link href={LIVE_PATH} className="open-live">
        Open the live panel
      </Link>
      <Button variant="secondary" onClick={() => setDismissed(new Set([...dismissed, ...shown]))}>
        Dismiss
      </Button>
    </div>
  );
}
