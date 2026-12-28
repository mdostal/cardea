// Registers the installed app's service worker (S12.01, PANT-3321). The worker and its scope are named
// from the app's base, never from the page's own address: a page opened at a deep link such as
// `/ui/settings/setup` would otherwise ask for `/ui/settings/sw.js` and get `index.html` back. Plain
// module code, as the CSP allows no inline script.
//
// It also shows a new version (PANT-3554). The worker says when one took over (`public/update-sw.js`). A page nobody
// touched yet reloads by itself; one in use is never reloaded under a talk or a half-written answer, so it offers to.
import { useSyncExternalStore } from 'react';

let ready = false;
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** True once a newer version waits for this page to be loaded again. */
export const useNewVersion = (): boolean => useSyncExternalStore(subscribe, () => ready);

/** Registers `<base>/sw.js` with scope `<base>/` once the page has loaded; nothing without workers. */
export function registerServiceWorker(base: string, nav: Navigator = navigator, win: Window = window): void {
  if (!('serviceWorker' in nav)) return;
  let used = false;
  const use = () => {
    used = true;
  };
  win.addEventListener('pointerdown', use, { once: true, capture: true });
  win.addEventListener('keydown', use, { once: true, capture: true });
  nav.serviceWorker.addEventListener('message', (event) => {
    if (event.data?.type !== 'cardea:updated') return;
    event.ports[0]?.postMessage(true);
    if (!used) {
      win.location.reload();
      return;
    }
    ready = true;
    for (const listener of listeners) listener();
  });
  win.addEventListener('load', () => {
    void nav.serviceWorker
      .register(`${base}/sw.js`, { scope: `${base}/` })
      .then((registration) => {
        // A page left open for days asks again when somebody comes back to it.
        win.document.addEventListener('visibilitychange', () => {
          if (win.document.visibilityState === 'visible') void registration.update().catch(() => undefined);
        });
      })
      .catch(() => undefined);
  });
}
