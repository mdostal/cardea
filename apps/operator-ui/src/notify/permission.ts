// Whether this page may show system notifications. The browser asks the operator only when
// `askPermission` runs, and that runs only from a button (the alert switch on the install page, and
// later in settings and the empty live panel), never on load. Whatever the answer, the in-page
// alert (`CallAlerts`) still works.

/**
 * - `unsupported`: no Notification API (an older browser, or a phone browser outside an installed app).
 * - `insecure`: plain http on another machine's address; browsers refuse notifications there.
 * - `default`, `granted`, `denied`: the browser's own answer.
 */
export type NotificationState = 'unsupported' | 'insecure' | NotificationPermission;

export function notificationState(win: Window & typeof globalThis = window): NotificationState {
  if (!('Notification' in win) || typeof win.Notification !== 'function') return 'unsupported';
  if (!win.isSecureContext) return 'insecure';
  return win.Notification.permission;
}

/** Opens the browser's permission prompt. Call it from a click handler only. */
export async function askPermission(win: Window & typeof globalThis = window): Promise<NotificationState> {
  const state = notificationState(win);
  if (state !== 'default') return state;
  try {
    return await win.Notification.requestPermission();
  } catch {
    return notificationState(win);
  }
}

const TONE_KEY = 'cardea.alert-tone';

/** The optional tone is off until the operator turns it on; the choice stays in this browser. */
export function toneEnabled(): boolean {
  try {
    return window.localStorage.getItem(TONE_KEY) === 'on';
  } catch {
    return false;
  }
}

export function setToneEnabled(on: boolean) {
  try {
    if (on) window.localStorage.setItem(TONE_KEY, 'on');
    else window.localStorage.removeItem(TONE_KEY);
  } catch {
    // Storage refused (private mode): the tone stays off.
  }
}
