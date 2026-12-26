// What happens when a call starts: a system notification (when the operator allowed them) with a
// fixed title and the name the operator calls the receptionist, and an optional short tone. The notification never holds
// caller text: nothing from `event.untrusted` is read here, and a lock screen is not the operator
// listener. The in-page banner and tab title are in `CallAlerts.tsx` and need no permission.
import type { StreamEvent } from '../api/events';
import { MEETING_TEXTS, type MeetingNews } from './meeting-state';
import { notificationState } from './permission';

export const CALL_START_TITLE = 'Cardea: a call has started';
/** A `session.started` older than this (a replay on load) lights the banner but does not notify. */
export const FRESH_MS = 2 * 60_000;
const TEST_TALK = 'channel.local';

export interface CallChange {
  kind: 'started' | 'ended';
  sessionId: string;
  /** Started within `FRESH_MS` of now (or with no readable time). */
  fresh: boolean;
}

export interface CallWatch {
  /** The change this event makes, or null. A second `session.started` for a session makes none. */
  observe(event: StreamEvent): CallChange | null;
  /** Sessions started and not yet ended, oldest first. */
  active(): string[];
}

export function createCallWatch(now: () => number = Date.now): CallWatch {
  const seen = new Set<string>();
  const live = new Set<string>();
  return {
    observe(event) {
      const id = event.sessionId;
      if (!id) return null;
      if (event.type === 'session.started') {
        // The operator's own test talk is no call to be told about.
        if (seen.has(id) || event.channel?.id === TEST_TALK) return null;
        seen.add(id);
        live.add(id);
        const at = Date.parse(event.at);
        return { kind: 'started', sessionId: id, fresh: Number.isNaN(at) || now() - at <= FRESH_MS };
      }
      if (event.type === 'session.ended') {
        seen.add(id);
        if (!live.delete(id)) return null;
        return { kind: 'ended', sessionId: id, fresh: true };
      }
      return null;
    },
    active: () => [...live],
  };
}

/** The app's own copy of a public file, found next to the manifest (the app is served under `/ui/`). */
function asset(name: string, doc: Document): string {
  const manifest = doc.querySelector<HTMLLinkElement>('link[rel="manifest"]');
  try {
    return new URL(name, manifest?.href || doc.baseURI).href;
  } catch {
    return name;
  }
}

export interface CallNotice {
  /** The name the operator calls the receptionist. */
  receptionist: string;
  sessionId: string;
  /** Brings the live panel up; runs when the operator clicks the notification. */
  onOpen(): void;
}

/** Everything a notification carries: the fixed title, the receptionist's name and the app's icons. */
export function noticeOptions(receptionist: string, sessionId: string, doc: Document = document): NotificationOptions {
  return {
    body: `Receptionist: ${receptionist}`,
    tag: `cardea-call-${sessionId}`,
    ...icons(doc),
    data: { open: 'live' },
  };
}

const icons = (doc: Document) => ({ icon: asset('icon-192.png', doc), badge: asset('badge-96.png', doc) });

/** A meeting's notification (meeting-state.ts): fixed text, the receptionist's name, and the Meetings screen on a click. */
export function showMeetingNotification(
  { receptionist, meetingId, cause, onOpen }: MeetingNews & { receptionist: string; onOpen(): void },
  win: Window & typeof globalThis = window,
): boolean {
  const { title, body } = MEETING_TEXTS[cause];
  const options = {
    body: `${body}. Receptionist: ${receptionist}`,
    tag: `cardea-meeting-${cause}-${meetingId}`,
    ...icons(win.document),
    data: { open: 'meetings' },
  };
  return show(title, options, onOpen, win);
}

/**
 * Shows one notification when permission is granted; does nothing otherwise. Where the page may not
 * construct a notification itself (Chrome on Android), the service worker shows it and
 * `notify-sw.js` brings the app to the front on click.
 */
export function showCallNotification(notice: CallNotice, win: Window & typeof globalThis = window): boolean {
  return show(CALL_START_TITLE, noticeOptions(notice.receptionist, notice.sessionId, win.document), notice.onOpen, win);
}

function show(
  title: string,
  options: NotificationOptions,
  onOpen: () => void,
  win: Window & typeof globalThis,
): boolean {
  if (notificationState(win) !== 'granted') return false;
  try {
    const notification = new win.Notification(title, options);
    notification.onclick = () => {
      win.focus();
      onOpen();
      notification.close();
    };
    return true;
  } catch {
    void win.navigator.serviceWorker
      ?.getRegistration()
      .then((registration) => registration?.showNotification(title, options))
      .catch(() => {});
    return true;
  }
}

/** A short two-note chime made with Web Audio; silent where audio is unavailable or blocked. */
export function playTone(win: Window & typeof globalThis = window) {
  const Context = (win as Window & { AudioContext?: typeof AudioContext }).AudioContext;
  if (!Context) return;
  try {
    const context = new Context();
    const start = context.currentTime;
    const gain = context.createGain();
    gain.connect(context.destination);
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(0.2, start + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.45);
    [660, 880].forEach((frequency, index) => {
      const oscillator = context.createOscillator();
      oscillator.type = 'sine';
      oscillator.frequency.value = frequency;
      oscillator.connect(gain);
      oscillator.start(start + index * 0.18);
      oscillator.stop(start + index * 0.18 + 0.2);
    });
    setTimeout(() => void context.close().catch(() => {}), 800);
  } catch {
    // No audio device or autoplay refused: the banner and title still show.
  }
}
