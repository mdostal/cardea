// PANT-3321: the page registers the service worker from the app's base, so a page opened at a deep link
// (`/ui/settings/setup`) registers the same `/ui/sw.js` with scope `/ui/` as `/ui/` does, instead of
// asking for a script relative to its own address.
import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { registerServiceWorker, useNewVersion } from '../../src/app/service-worker';

function browser() {
  const register = vi.fn(async () => ({}) as ServiceWorkerRegistration);
  const worker = Object.assign(new EventTarget(), { register });
  const nav = { serviceWorker: worker } as unknown as Navigator;
  const reload = vi.fn();
  const win = Object.assign(new EventTarget(), {
    location: { reload },
    document: new EventTarget(),
  }) as unknown as Window;
  const answer = vi.fn();
  return {
    register,
    nav,
    win,
    reload,
    answer,
    load: () => win.dispatchEvent(new Event('load')),
    updated: () =>
      worker.dispatchEvent(
        Object.assign(new Event('message'), { data: { type: 'cardea:updated' }, ports: [{ postMessage: answer }] }),
      ),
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

  it('a page nobody touched loads the new version by itself (PANT-3554)', () => {
    const { nav, win, reload, answer, updated } = browser();
    registerServiceWorker('/ui', nav, win);
    updated();
    expect(answer).toHaveBeenCalledOnce();
    expect(reload).toHaveBeenCalledOnce();
  });

  it('a page in use is never loaded again under its reader, who is told instead (PANT-3554)', async () => {
    const { nav, win, reload, answer, updated } = browser();
    registerServiceWorker('/ui', nav, win);
    const { result } = renderHook(() => useNewVersion());
    win.dispatchEvent(new Event('pointerdown'));
    expect(result.current).toBe(false);
    act(() => void updated());
    expect(answer).toHaveBeenCalledOnce();
    expect(reload).not.toHaveBeenCalled();
    expect(result.current).toBe(true);
  });

  it('does nothing in a browser without service workers', () => {
    const { win } = browser();
    const listen = vi.spyOn(win, 'addEventListener');
    registerServiceWorker('/ui', {} as Navigator, win);
    expect(listen).not.toHaveBeenCalled();
  });
});
