// The in-page steps of a Google Meet join through the Cardea extension (D96, PANT-3236). Every function
// here is serialized into the extension and run in the meeting's own tab, so each one is self-contained:
// no imports, no closures, page text never becomes code or a selector.

interface DoorElement {
  textContent: string | null;
  value?: string;
  getAttribute(name: string): string | null;
  checkVisibility?(options?: { visibilityProperty?: boolean }): boolean;
  click(): void;
}
declare const document: {
  body?: { innerText: string };
  querySelector(selector: string): DoorElement | null;
  querySelectorAll(selector: string): ArrayLike<DoorElement>;
};
declare const location: { origin: string; pathname: string };
declare const window: {
  top: unknown;
  cardeaVoice?: {
    pcm(data: string): Promise<void>;
    drained(): Promise<number | undefined>;
    play(data: string): Promise<number | undefined>;
    stop(): Promise<number | undefined>;
    roomSound(data: string): Promise<void>;
    stopRoomSound(): Promise<void>;
  };
  cardeaCamera?: { setState(state: string): void; stop(): void };
  cardeaFrame?: (packet: unknown) => Promise<void>;
  postMessage(message: unknown, target: string): void;
  addEventListener(type: 'message', fn: (event: { source: unknown; data: unknown }) => void): void;
  cardeaRelay?: boolean;
};
declare const chrome: { runtime: { sendMessage(message: unknown): Promise<unknown> } };

/** What the Meet tab shows on the way in and while inside. */
export interface DoorView {
  /** False when the tab is not on meet.google.com: Google sent it to a sign-in page. */
  meet: boolean;
  /** The call controls: inside the meeting. */
  inside: boolean;
  lobby?: boolean;
  /** The join button and what it says: `join` (signed in, allowed in) or `ask` (knocks). */
  door?: 'join' | 'ask';
  /** The guest name field: this profile is not signed in to Google. */
  guest: boolean;
  /** Meet turned the receptionist away. */
  denied: boolean;
  /** Meet asks to sign in. */
  signIn: boolean;
  /** The microphone is off. */
  muted: boolean;
  /** Captions: `on`, `off` (the button offers to turn them on) or undefined when neither shows. */
  captions?: 'on' | 'off';
  /** The receptionist's voice is in the page (installVoice ran). */
  voice: boolean;
  /** Outside the call: why, as meetPage's `read` tells it (removed, ended, or a dialog over the page). */
  exit?: 'removed' | 'ended' | 'overlay';
}

export type DoorAction = 'read' | '' | 'join' | 'unmute' | 'captions' | 'leave';

/** Reads the way in and, with `act`, presses that one button. Returns what showed before the press. */
export function meetDoor(act: DoorAction): DoorView {
  const off: DoorView = {
    meet: false,
    inside: false,
    guest: false,
    denied: false,
    signIn: false,
    muted: false,
    voice: false,
  };
  if (location.origin !== 'https://meet.google.com' || window !== window.top) return off;
  const shown = (el: DoorElement) =>
    typeof el.checkVisibility === 'function' ? el.checkVisibility({ visibilityProperty: true }) : true;
  const name = (el: DoorElement) => (el.getAttribute('aria-label') ?? el.textContent ?? '').replace(/\s+/g, ' ').trim();
  const buttons = Array.from(document.querySelectorAll('button, [role="button"]')).filter(shown);
  const button = (re: RegExp) => buttons.find((b) => re.test(name(b)));
  const said = (re: RegExp) =>
    Array.from(document.querySelectorAll('h1, h2, [role="heading"], [role="alert"], [aria-live]')).some(
      (el) => shown(el) && re.test((el.textContent ?? '').trim()),
    );
  const hangup = button(/^leave call/i);
  // Invited accounts see Leave call even while the host has yet to admit them.
  const lobby =
    act !== 'read' &&
    !!hangup &&
    // biome-ignore lint/performance/useDomNodeTextContent: hidden lobby text must not hold admission.
    /please wait until a meeting host brings you into the call/i.test(document.body?.innerText ?? '');
  const join = button(/^(join now|ask to join|switch here)$/i);
  const guest = Array.from(document.querySelectorAll('input[type="text"], input:not([type])')).some(
    (el) => shown(el) && /your name/i.test(el.getAttribute('aria-label') ?? el.getAttribute('placeholder') ?? ''),
  );
  const mic = button(/^turn on microphone/i);
  const captionsOn = button(/^turn on captions/i);
  const captionsOff = button(/^turn off captions/i);
  const view: DoorView = {
    meet: true,
    inside: hangup !== undefined && !lobby,
    lobby,
    guest,
    denied: said(/^(?:you can.t join this (?:video )?call|your request to join was denied|you weren.t let in)/i),
    signIn: said(/^sign in to join/i) || button(/^sign in$/i) !== undefined,
    muted: mic !== undefined,
    voice: Boolean(window.cardeaVoice),
  };
  if (join) view.door = /ask/i.test(name(join)) ? 'ask' : 'join';
  if (!view.inside) {
    if (said(/^you(?:.ve| have| were) (?:been )?removed from the meeting$/i)) view.exit = 'removed';
    else if (said(/^the meeting has ended$/i)) view.exit = 'ended';
    else if (Array.from(document.querySelectorAll('[role="dialog"]')).some(shown)) view.exit = 'overlay';
  }
  if (captionsOff) view.captions = 'on';
  else if (captionsOn) view.captions = 'off';
  if (act === 'join') join?.click();
  if (act === 'unmute') mic?.click();
  if (act === 'captions') captionsOn?.click();
  if (act === 'leave') hangup?.click();
  return view;
}

/** Whether a Meet page shows a Google account: `signed_in`, `signed_out`, or `unknown` while it loads. */
export function meetAccount(): 'signed_in' | 'signed_out' | 'unknown' {
  if (location.origin !== 'https://meet.google.com') return 'signed_out';
  if (document.querySelector('a[aria-label^="Google Account"], [aria-label^="Google Account:"]')) return 'signed_in';
  const signIn = Array.from(document.querySelectorAll('a, button')).some((el) =>
    /^sign in$/i.test((el.textContent ?? el.getAttribute('aria-label') ?? '').trim()),
  );
  return signIn ? 'signed_out' : 'unknown';
}

/** The voice and camera controls installVoice puts in the page, called by name. */
export function voicePcm(data: string) {
  return window.cardeaVoice?.pcm(data);
}
export function voiceDrained() {
  return window.cardeaVoice?.drained();
}
export function voicePlay(data: string) {
  return window.cardeaVoice?.play(data);
}
export function voiceStop() {
  return window.cardeaVoice?.stop();
}
export function voiceRoomSound(data: string) {
  return window.cardeaVoice?.roomSound(data);
}
export function voiceStopRoomSound() {
  return window.cardeaVoice?.stopRoomSound();
}
export function cameraState(state: string) {
  window.cardeaCamera?.setState(state);
}
export function cameraStop() {
  window.cardeaCamera?.stop();
}

/**
 * In the page (main world), before installReceivers: what Playwright's binding did. Audio frames go to the
 * extension's relay in the same tab by a message to this window only, never to another origin.
 */
export function frameShim() {
  if (location.origin !== 'https://meet.google.com' || window !== window.top || window.cardeaFrame) return;
  window.cardeaFrame = async (packet: unknown) => window.postMessage({ cardea: 'frame', packet }, location.origin);
}

/** In the extension's isolated world of the same tab: hands audio frames from frameShim to the worker. */
export function frameRelay() {
  if (window.cardeaRelay) return;
  window.cardeaRelay = true;
  window.addEventListener('message', (event) => {
    const data = event.data as { cardea?: unknown; packet?: unknown } | null;
    if (event.source !== window || data?.cardea !== 'frame') return;
    void chrome.runtime.sendMessage({ t: 'frame', packet: data.packet }).catch(() => {});
  });
}
