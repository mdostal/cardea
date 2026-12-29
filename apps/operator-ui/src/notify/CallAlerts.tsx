// The in-page alert, which always works: while a call is in progress on the selected receptionist,
// an accent banner sits above the screen and the tab title says so. It reads the event stream for
// the selected receptionist only, and only the event type, session id and time; caller text is
// never read. Notifications and the tone come from `call-start.ts`.
//
// The same stream says when a meeting waits for the operator, was missed, or the receptionist asks them
// to come (`meeting-state.ts`): one notification each, and a banner that links to the Meetings screen
// until that screen is opened.
import { useEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'wouter';
import { Face } from '../app/Face';
import { type Receptionist, useReceptionists } from '../app/receptionists';
import { useSelection, useServices } from '../app/services';
import { Button } from '../components/Button';
import { createCallWatch, playTone, showCallNotification, showMeetingNotification } from './call-start';
import { createMeetingWatch, MEETING_TEXTS, type MeetingCause } from './meeting-state';
import { toneEnabled } from './permission';

export const LIVE_PATH = '/live';
const MEETINGS = '/meetings';
export const ALERT_TITLE_PREFIX = 'Call started · ';

/** Message the service worker posts when the operator clicks a notification it showed. */
const OPEN_LIVE = 'cardea:open-live';
const OPEN_MEETINGS = 'cardea:open-meetings';

export function CallAlerts() {
  const { openStream } = useServices();
  const { slug } = useSelection();
  const { list, nameOf } = useReceptionists();
  /** With several, the banner shows the face of the one it is about too. */
  const face = (list?.length ?? 0) > 1 ? list?.find((one) => one.slug === slug) : undefined;
  // Read when a notification is made, so a new name does not open the stream again.
  const naming = useRef(nameOf);
  naming.current = nameOf;
  const [location, navigate] = useLocation();
  const [active, setActive] = useState<string[]>([]);
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(new Set());
  const [meeting, setMeeting] = useState<MeetingCause | null>(null);

  useEffect(() => {
    if (!slug) return;
    const watch = createCallWatch();
    const meetings = createMeetingWatch();
    const openLive = () => navigate(LIVE_PATH);
    const handle = openStream({
      slug,
      keepsAlerts: true,
      onEvent(event) {
        const news = meetings.observe(event);
        if (news) {
          setMeeting(news.cause);
          showMeetingNotification({ receptionist: naming.current(slug), ...news, onOpen: () => navigate(MEETINGS) });
          return;
        }
        const change = watch.observe(event);
        if (!change) return;
        setActive(watch.active());
        if (change.kind !== 'started' || !change.fresh) return;
        showCallNotification({ receptionist: naming.current(slug), sessionId: change.sessionId, onOpen: openLive });
        if (toneEnabled()) playTone();
      },
    });
    return () => {
      handle.close();
      setActive([]);
      setDismissed(new Set());
      setMeeting(null);
    };
  }, [slug, openStream, navigate]);

  // The screen itself says it: opening it is the answer to the banner.
  useEffect(() => {
    if (location === MEETINGS && meeting !== null) setMeeting(null);
  }, [location, meeting]);

  useEffect(() => {
    const worker = navigator.serviceWorker;
    if (!worker) return;
    const onMessage = (message: MessageEvent) => {
      if (message.data?.type === OPEN_LIVE) navigate(LIVE_PATH);
      if (message.data?.type === OPEN_MEETINGS) navigate(MEETINGS);
    };
    worker.addEventListener('message', onMessage);
    return () => worker.removeEventListener('message', onMessage);
  }, [navigate]);

  const shown = active.filter((id) => !dismissed.has(id));

  useEffect(() => {
    if (shown.length === 0) return;
    document.title = `${ALERT_TITLE_PREFIX}${document.title}`;
    return () => {
      // The screen may have changed meanwhile: only the mark goes.
      if (document.title.startsWith(ALERT_TITLE_PREFIX))
        document.title = document.title.slice(ALERT_TITLE_PREFIX.length);
    };
  }, [shown.length]);

  if (!slug) return null;
  return (
    <>
      {shown.length > 0 ? (
        <CallBanner
          receptionist={nameOf(slug)}
          face={face}
          shown={shown}
          onDismiss={() => setDismissed(new Set([...dismissed, ...shown]))}
        />
      ) : null}
      {meeting !== null && location !== MEETINGS ? (
        <div className="call-alert meeting-alert" role="alert" data-cause={meeting}>
          {face ? <Face one={face} small /> : null}
          <p>
            <strong>{MEETING_TEXTS[meeting].banner}</strong> on {nameOf(slug)}.
          </p>
          <Link href={MEETINGS} className="open-live">
            Open the meetings
          </Link>
          <Button variant="secondary" onClick={() => setMeeting(null)}>
            Dismiss
          </Button>
        </div>
      ) : null}
    </>
  );
}

function CallBanner({
  receptionist,
  face,
  shown,
  onDismiss,
}: {
  receptionist: string;
  face: Receptionist | undefined;
  shown: readonly string[];
  onDismiss(): void;
}) {
  return (
    <div className="call-alert" role="alert">
      {face ? <Face one={face} small /> : null}
      <p>
        <strong>{shown.length === 1 ? 'A call has started' : `${shown.length} calls in progress`}</strong> on{' '}
        {receptionist}.
      </p>
      <Link href={LIVE_PATH} className="open-live">
        Open the live panel
      </Link>
      <Button variant="secondary" onClick={onDismiss}>
        Dismiss
      </Button>
    </div>
  );
}
