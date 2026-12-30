// The in-page alert, which always works: while a call is in progress with any receptionist this sign-in may see
// (PANT-3886; it was the one worked with only), an accent banner sits above the screen and the tab title says so. It
// names the receptionist, and its company when there are several, and opens that very call with that receptionist
// chosen. It reads the event type, whose it is, the session id and the time; caller text is never read. Notifications
// and the tone come from `call-start.ts`.
//
// The same stream says when a meeting waits for the operator, was missed, or the receptionist asks them
// to come (`meeting-state.ts`): one notification each, and a line that links to that receptionist's Meetings screen
// until that screen is opened.
import { useEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'wouter';
import { Face } from '../app/Face';
import { useLiveNow } from '../app/live-now';
import { useReceptionists } from '../app/receptionists';
import { useScope } from '../app/scope';
import { useSelection } from '../app/services';
import { Button } from '../components/Button';
import { SETUP_HELPER } from '../setup/setup-helper';
import { createCallWatch, isTestTalk, playTone, showCallNotification, showMeetingNotification } from './call-start';
import { createMeetingWatch, MEETING_TEXTS, type MeetingCause } from './meeting-state';
import { toneEnabled } from './permission';

export const LIVE_PATH = '/live';
const MEETINGS = '/meetings';
export const ALERT_TITLE_PREFIX = 'Call started · ';
/** More lines than this would push the page away; the rest is counted. */
const MOST_LINES = 3;

/** Messages the service worker posts when the operator clicks a notification it showed. */
const OPEN_LIVE = 'cardea:open-live';
const OPEN_MEETINGS = 'cardea:open-meetings';

/** The live view of one conversation, with whose it is (`ForHolder` chooses that receptionist). */
export const livePath = (receptionist: string, id: string) =>
  `${LIVE_PATH}/${encodeURIComponent(id)}?of=${encodeURIComponent(receptionist)}`;

interface MeetingNote {
  receptionist: string;
  cause: MeetingCause;
}

export function CallAlerts() {
  const { conversations, listen } = useLiveNow();
  const { slug, select } = useSelection();
  const { list, nameOf } = useReceptionists();
  const { companies } = useScope();
  const [location, navigate] = useLocation();
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(new Set());
  const [meetings, setMeetings] = useState<readonly MeetingNote[]>([]);

  /** Who, and for which company when there are several. */
  const named = (who: string): string => {
    const company = companies.find((one) => one.receptionists.some((receptionist) => receptionist.slug === who));
    return companies.length > 1 && company?.name ? `${nameOf(who)} at ${company.name}` : nameOf(who);
  };
  const openMeetings = (who: string) => {
    if (list?.some((one) => one.slug === who)) select(who);
    navigate(MEETINGS);
  };
  // Read when something happens, so a new name does not make the watch forget what it told.
  const now = useRef({ named, navigate, openMeetings });
  now.current = { named, navigate, openMeetings };

  useEffect(() => {
    const watch = createCallWatch();
    const states = createMeetingWatch();
    return listen({
      onEvent(event) {
        const who = event.receptionist;
        if (!who || who === SETUP_HELPER) return;
        const news = states.observe(event);
        if (news) {
          const note = { receptionist: who, cause: news.cause };
          setMeetings((old) => [note, ...old.filter((one) => one.receptionist !== who || one.cause !== news.cause)]);
          const onOpen = () => now.current.openMeetings(who);
          showMeetingNotification({ receptionist: now.current.named(who), slug: who, ...news, onOpen });
          return;
        }
        const change = watch.observe(event);
        if (change?.kind !== 'started' || !change.fresh) return;
        const { sessionId } = change;
        const onOpen = () => now.current.navigate(livePath(who, sessionId));
        showCallNotification({ receptionist: now.current.named(who), slug: who, sessionId, onOpen });
        if (toneEnabled()) playTone();
      },
      onLive() {},
      onRestart() {},
    });
  }, [listen]);

  // The screen itself says it: opening it is the answer to the banner.
  const seen = location === MEETINGS && meetings.some((one) => one.receptionist === slug);
  useEffect(() => {
    if (seen) setMeetings((old) => old.filter((one) => one.receptionist !== slug));
  }, [seen, slug]);

  useEffect(() => {
    const worker = navigator.serviceWorker;
    if (!worker) return;
    const onMessage = ({ data }: MessageEvent) => {
      const who = typeof data?.receptionist === 'string' ? data.receptionist : null;
      const { navigate: go, openMeetings: meet } = now.current;
      if (data?.type === OPEN_LIVE)
        go(who !== null && typeof data.session === 'string' ? livePath(who, data.session) : LIVE_PATH);
      if (data?.type === OPEN_MEETINGS) who === null ? go(MEETINGS) : meet(who);
    };
    worker.addEventListener('message', onMessage);
    return () => worker.removeEventListener('message', onMessage);
  }, []);

  // The operator's own test talk is no call to be told about.
  const shown = conversations.filter(
    (one) => one.endedAt === undefined && !dismissed.has(one.id) && !isTestTalk(one.channel),
  );

  useEffect(() => {
    if (shown.length === 0) return;
    document.title = `${ALERT_TITLE_PREFIX}${document.title}`;
    return () => {
      // The screen may have changed meanwhile: only the mark goes.
      if (document.title.startsWith(ALERT_TITLE_PREFIX))
        document.title = document.title.slice(ALERT_TITLE_PREFIX.length);
    };
  }, [shown.length]);

  const several = (list?.length ?? 0) > 1;
  const faceOf = (who: string) => {
    const one = several ? list?.find((receptionist) => receptionist.slug === who) : undefined;
    return one ? <Face one={one} small /> : null;
  };
  // One line for each receptionist, the newest call first.
  const calls = new Map<string, string[]>();
  for (const { receptionist, id } of [...shown].reverse())
    calls.set(receptionist, [...(calls.get(receptionist) ?? []), id]);
  const lines = [...calls].slice(0, MOST_LINES);
  const elsewhere = lines.some(([who]) => who !== slug);
  const notes = meetings.filter((one) => location !== MEETINGS || one.receptionist !== slug).slice(0, MOST_LINES);

  return (
    <>
      {lines.length > 0 ? (
        <div className="call-alert" role="alert" data-elsewhere={elsewhere || undefined}>
          <div className="call-alert-lines">
            {lines.map(([who, ids]) => (
              <div key={who} className="call-alert-line" data-receptionist={who} data-here={who === slug || undefined}>
                {faceOf(who)}
                <p>
                  <strong>{ids.length === 1 ? 'A call has started' : `${ids.length} calls in progress`}</strong> on{' '}
                  {named(who)}.
                </p>
                <Link href={livePath(who, ids[0] ?? '')} className="open-live">
                  Open the live panel
                  {lines.length > 1 ? <span className="sr-only"> of {named(who)}</span> : null}
                </Link>
              </div>
            ))}
            {calls.size > MOST_LINES ? (
              <p className="call-alert-more">
                And {calls.size - MOST_LINES} more. <Link href="/calls">See them all</Link>
              </p>
            ) : null}
          </div>
          <Button
            variant="secondary"
            onClick={() => setDismissed(new Set([...dismissed, ...shown.map((one) => one.id)]))}
          >
            Dismiss
          </Button>
        </div>
      ) : null}
      {notes.map(({ receptionist: who, cause }) => (
        <div key={`${who} ${cause}`} className="call-alert meeting-alert" role="alert" data-cause={cause}>
          {faceOf(who)}
          <p>
            <strong>{MEETING_TEXTS[cause].banner}</strong> on {named(who)}.
          </p>
          <Link href={MEETINGS} className="open-live" onClick={() => openMeetings(who)}>
            Open the meetings
          </Link>
          <Button
            variant="secondary"
            onClick={() => setMeetings((old) => old.filter((one) => one.receptionist !== who || one.cause !== cause))}
          >
            Dismiss
          </Button>
        </div>
      ))}
    </>
  );
}
