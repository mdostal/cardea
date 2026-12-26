// PANT-3321: the page registers the service worker from the app's base, so a page opened at a deep link
// (`/ui/settings/setup`) registers the same `/ui/sw.js` with scope `/ui/` as `/ui/` does, instead of
// asking for a script relative to its own address.
import { describe, expect, it, vi } from 'vitest';
import { registerServiceWorker } from '../../src/app/service-worker';

function browser() {
  const register = vi.fn(async () => ({}) as ServiceWorkerRegistration);
  const listeners: Array<() => void> = [];
  const nav = { serviceWorker: { register, addEventListener: vi.fn() } } as unknown as Navigator;
  const win = {
    addEventListener: (_type: string, listener: () => void) => listeners.push(listener),
  } as unknown as Window;
  return {
    register,
    nav,
    win,
    load: () => {
      for (const listener of listeners) listener();
    },
  };
}

describe('PANT-3321 service worker registration', () => {
  it('registers /ui/sw.js with scope /ui/ once the page has loaded', () => {
    const { register, nav, win, load } = browser();
    registerServiceWorker('/ui', nav, win);
    expect(register).not.toHaveBeenCalled();
    load();
    expect(register).toHaveBeenCalledWith('/ui/sw.js', { scope: '/ui/' });
  });

  it('registers at the root when the app is served at /', () => {
    const { register, nav, win, load } = browser();
    registerServiceWorker('', nav, win);
    load();
    expect(register).toHaveBeenCalledWith('/sw.js', { scope: '/' });
  });

  it('does nothing in a browser without service workers', () => {
    const { win } = browser();
    const listen = vi.spyOn(win, 'addEventListener');
    registerServiceWorker('/ui', {} as Navigator, win);
    expect(listen).not.toHaveBeenCalled();
  });
});
