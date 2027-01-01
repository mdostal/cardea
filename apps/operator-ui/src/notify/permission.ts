// Whether this page may show system notifications. The browser asks the operator only when
// `askPermission` runs, and that runs only from a button (the alert switch on the install page, and
// later in settings and the empty live panel), never on load. Whatever the answer, the in-page
// alert (`CallAlerts`) still works.

import { atDoor, shared } from '../api/place';

/** What the page says where several companies share its address. */
export const OWN_APP_NOTIFIES = "Notifications still come from each company's own app.";

/**
 * - `unsupported`: no Notification API (an older browser, or a phone browser outside an installed app).
 * - `company`: one company of several at this address (s51): only its own app notifies, so that no click opens another.
 * - `insecure`: plain http on another machine's address; browsers refuse notifications there.
 * - `default`, `granted`, `denied`: the browser's own answer.
 */
export type NotificationState = 'company' | 'unsupported' | 'insecure' | NotificationPermission;

export function notificationState(win: Window & typeof globalThis = window): NotificationState {
  if (atDoor()) return 'company';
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
    return shared.get(TONE_KEY) === 'on';
  } catch {
    return false;
  }
}

export function setToneEnabled(on: boolean) {
  try {
    if (on) shared.set(TONE_KEY, 'on');
    else shared.remove(TONE_KEY);
  } catch {
    // Storage refused (private mode): the tone stays off.
  }
}
