// How to add the Cardea app on this device, and the call alert switch. Installing and notifications
// need a secure context: loopback counts, a phone on the network needs an https address of the
// operator's own. Over plain http the page says so and offers no install button; the app still works
// as a page with the in-page alert.
import { useSyncExternalStore } from 'react';
import { Button } from '../components/Button';
import { AlertSwitch } from '../notify/AlertSwitch';

export const INSTALL_PATH = '/install';

/** Chrome and Edge's install event; not in the DOM typings. */
export interface InstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

let pending: InstallPromptEvent | null = null;
const listeners = new Set<() => void>();
const publish = () => {
  for (const listener of listeners) listener();
};

/**
 * Keeps the browser's install offer for the install button. Call once at start-up: the event fires
 * soon after load, usually before this screen is open.
 */
export function captureInstallPrompt(win: Window = window) {
  win.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    pending = event as InstallPromptEvent;
    publish();
  });
  win.addEventListener('appinstalled', () => {
    pending = null;
    publish();
  });
}

/** The browser's install offer, when it has made one and it has not been used. */
export function useInstallPrompt(): InstallPromptEvent | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => pending,
    () => null,
  );
}

/** True when this page runs as the installed app, in a window of its own. */
export function installed(): boolean {
  return window.matchMedia?.('(display-mode: standalone)').matches === true;
}

/** Opens the browser's own install dialog. */
export function install(event: InstallPromptEvent) {
  pending = null;
  publish();
  void event.prompt().catch(() => {});
}

export type Device = 'iphone' | 'android' | 'desktop';

/** Which install steps to show first; a guess from the browser's own description, used for wording only. */
export function deviceOf(userAgent: string = navigator.userAgent): Device {
  if (/iPhone|iPad|iPod/.test(userAgent)) return 'iphone';
  if (/Android/.test(userAgent)) return 'android';
  return 'desktop';
}

/** The install steps for each kind of device. */
export const STEPS: Readonly<Record<Device, string>> = {
  desktop: 'Chrome or Edge on a computer: the install icon at the right of the address bar.',
  android: 'Android: the browser menu, then "Install app" or "Add to Home screen".',
  iphone: 'iPhone or iPad: Safari\'s Share button, then "Add to Home Screen".',
};

function HowTo() {
  const offer = useInstallPrompt();
  if (installed()) return <p>Cardea is installed on this device and opens in its own window.</p>;
  return (
    <>
      {offer ? (
        <p>
          <Button onClick={() => install(offer)}>Add the Cardea app</Button>
        </p>
      ) : null}
      <ul>
        <li>{STEPS.desktop}</li>
        <li>{STEPS.android}</li>
        <li>{STEPS.iphone}</li>
      </ul>
    </>
  );
}

export function InstallHint() {
  const secure = window.isSecureContext === true;
  return (
    <section aria-labelledby="screen-title">
      <h1 id="screen-title">Install and alerts</h1>
      <h2>Install it</h2>
      {secure ? (
        <HowTo />
      ) : (
        <>
          <p>
            Adding the Cardea app and call notifications need an https address. On this computer, open Cardea at its
            loopback address (127.0.0.1 or localhost). On a phone, put an https address of your own in front of the
            operator listener.
          </p>
          <p>
            Over plain http this page works as it is: when a call starts, the banner shows and the tab title changes.
          </p>
        </>
      )}
      <h2>Call alerts</h2>
      <p>
        When a call starts on the selected receptionist, a banner shows above every screen and the tab title changes. A
        notification says only that a call has started and on which receptionist, never who is calling.
      </p>
      <AlertSwitch />
    </section>
  );
}
