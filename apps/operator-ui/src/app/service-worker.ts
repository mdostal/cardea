// Registers the installed app's service worker (S12.01, PANT-3321). The worker and its scope are named
// from the app's base, never from the page's own address: a page opened at a deep link such as
// `/ui/settings/setup` would otherwise ask for `/ui/settings/sw.js` and get `index.html` back. Plain
// module code, as the CSP allows no inline script.

/** Registers `<base>/sw.js` with scope `<base>/` once the page has loaded; nothing without workers. */
export function registerServiceWorker(base: string, nav: Navigator = navigator, win: Window = window): void {
  if (!('serviceWorker' in nav)) return;
  const worker = nav.serviceWorker;
  let controlled = !!worker.controller;
  let used = false;
  const markUsed = () => {
    used = true;
  };
  for (const event of ['pointerdown', 'keydown', 'click', 'input', 'wheel', 'touchstart']) {
    win.addEventListener(event, markUsed, { capture: true, passive: true, once: true });
  }
  worker.addEventListener('message', (event) => {
    if (event.data === 'cardea-update-check') event.ports[0]?.postMessage(true);
  });
  worker.addEventListener('controllerchange', () => {
    if (!worker.controller) return;
    if (controlled) {
      if (used) offerReload(win);
      else win.location.reload();
    }
    controlled = true;
  });
  win.addEventListener('load', () => {
    void nav.serviceWorker.register(`${base}/sw.js`, { scope: `${base}/` }).catch(() => undefined);
  });
}

// Outside the route tree so changing screens neither loses the notice nor interrupts a talk.
function offerReload(win: Window): void {
  const doc = win.document;
  if (doc.querySelector('.app-update')) return;
  const notice = doc.createElement('div');
  notice.className = 'app-update call-alert';
  notice.setAttribute('role', 'status');
  notice.textContent = 'Cardea was updated.';
  const button = doc.createElement('button');
  button.className = 'btn btn-secondary';
  button.textContent = 'Load new version';
  button.onclick = () => win.location.reload();
  notice.append(button);
  doc.body.append(notice);
}
