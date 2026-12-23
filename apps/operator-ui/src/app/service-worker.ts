// Registers the installed app's service worker (S12.01, PANT-3321). The worker and its scope are named
// from the app's base, never from the page's own address: a page opened at a deep link such as
// `/ui/settings/setup` would otherwise ask for `/ui/settings/sw.js` and get `index.html` back. Plain
// module code, as the CSP allows no inline script.

/** Registers `<base>/sw.js` with scope `<base>/` once the page has loaded; nothing without workers. */
export function registerServiceWorker(base: string, nav: Navigator = navigator, win: Window = window): void {
  if (!('serviceWorker' in nav)) return;
  win.addEventListener('load', () => {
    void nav.serviceWorker.register(`${base}/sw.js`, { scope: `${base}/` }).catch(() => undefined);
  });
}
