// How to install Cardea on this device, and the call alert switch. Installing and notifications
// need a secure context: loopback counts, a phone on the network needs an https address of the
// operator's own. Over plain http the page says so and offers no install button; the app still works
// as a page with the in-page alert.
import { useSyncExternalStore } from 'react';
import { Button } from '../components/Button';
import { AlertSwitch } from '../notify/AlertSwitch';

export const INSTALL_PATH = '/install';

/** Chrome and Edge's install event; not in the DOM typings. */
interface InstallPromptEvent extends Event {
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

function useInstallPrompt(): InstallPromptEvent | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => pending,
    () => null,
  );
}

function installed(): boolean {
  return window.matchMedia?.('(display-mode: standalone)').matches === true;
}

function install(event: InstallPromptEvent) {
  pending = null;
  publish();
  void event.prompt().catch(() => {});
}

function HowTo() {
  const offer = useInstallPrompt();
  if (installed()) return <p>Cardea is installed on this device and opens in its own window.</p>;
  return (
    <>
      {offer ? (
        <p>
          <Button onClick={() => install(offer)}>Install Cardea</Button>
        </p>
      ) : null}
      <ul>
        <li>Chrome or Edge on a computer: the install icon at the right of the address bar.</li>
        <li>Android: the browser menu, then "Install app" or "Add to Home screen".</li>
        <li>iPhone or iPad: Safari's Share button, then "Add to Home Screen".</li>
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
            Installing Cardea and call notifications need an https address. On this computer, open Cardea at its
            loopback address (127.0.0.1 or localhost). On a phone, put an https address of your own in front of the
            operator listener.
          </p>
          <p>
            Over plain http this page works as it is: when a call starts, the banner shows and the tab title
            changes.
          </p>
        </>
      )}
      <h2>Call alerts</h2>
      <p>
        When a call starts on the selected receptionist, a banner shows above every screen and the tab title changes.
        A notification says only that a call has started and on which receptionist, never who is calling.
      </p>
      <AlertSwitch />
    </section>
  );
}
