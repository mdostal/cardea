// @vitest-environment node
// S12.02: the real service worker of the real build, run in a stand-in for a browser's worker scope
// (test/support/service-worker.ts). It caches the app shell when it installs and nothing after: every
// API request, read or write, goes to the operator listener and its answer is never stored, so no
// call, message or event sits in a phone's cache. Offline, the worker still opens the app from the
// shell, and the app shows the offline screen naming the install instead of anything it kept.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { OfflineScreen } from '../../src/app/Offline';
import { createReachability, PROBE_PATH } from '../../src/app/reachability';
import { buildApp, listFiles } from '../support/build';
import { loadWorker, type Network } from '../support/service-worker';

const ORIGIN = 'https://cardea.example.test:8752';
const SCOPE = '/ui/';

let dist = '';

beforeAll(async () => {
  dist = await buildApp();
}, 120_000);

const TYPES: Record<string, string> = {
  html: 'text/html',
  js: 'text/javascript',
  css: 'text/css',
  svg: 'image/svg+xml',
  png: 'image/png',
  ico: 'image/x-icon',
  webmanifest: 'application/manifest+json',
};

/**
 * The operator listener as the network: the built files under /ui/, and an answer for every API
 * address that names the request, so a stored copy would be told apart from a fresh one.
 */
function listener() {
  const seen: string[] = [];
  let online = true;
  let answer = 0;
  const network: Network = async (request) => {
    const url = new URL(request.url);
    seen.push(`${request.method} ${url.pathname}`);
    if (!online) throw new TypeError('Failed to fetch');
    if (url.pathname.startsWith('/api/') || url.pathname === PROBE_PATH) {
      answer += 1;
      const stream = url.pathname === '/api/v1/events/stream';
      return new Response(stream ? `data: {"n":${answer}}\n\n` : JSON.stringify({ data: { n: answer } }), {
        status: 200,
        headers: { 'content-type': stream ? 'text/event-stream' : 'application/json' },
      });
    }
    if (!url.pathname.startsWith(SCOPE)) return new Response('not found', { status: 404 });
    const name = url.pathname.slice(SCOPE.length) || 'index.html';
    try {
      const body = readFileSync(join(dist, name));
      return new Response(body, { status: 200, headers: { 'content-type': TYPES[name.split('.').pop() ?? ''] ?? '' } });
    } catch {
      return new Response(readFileSync(join(dist, 'index.html')), { headers: { 'content-type': 'text/html' } });
    }
  };
  return {
    network,
    seen,
    goOffline: () => {
      online = false;
    },
  };
}

/** What the app asks the operator listener for, as the page sends it. */
const API_REQUESTS = [
  {
    path: '/api/v1/operations/receptionist.list',
    init: { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' },
  },
  { path: '/api/v1/operations/call.list', init: { method: 'POST', body: '{"receptionist":"studio"}' } },
  { path: '/api/v1/events/stream', init: { method: 'GET', headers: { accept: 'text/event-stream' } } },
  { path: '/api/v1/status', init: { method: 'GET' } },
  { path: '/api/v1/operations/x', init: { method: 'GET' } },
  { path: PROBE_PATH, init: { method: 'GET' } },
] as const;

describe('S12.02 the service worker caches the shell only', () => {
  it('api responses are never cached; offline shows the offline screen', async () => {
    const net = listener();
    const worker = loadWorker(dist, { origin: ORIGIN, scope: SCOPE, network: net.network });
    await worker.install();
    await worker.activate();

    // Installed: the cache holds the shell, exactly the built files (the worker and its runtime aside).
    const shell = (await worker.caches.urls()).map((url) => {
      const parsed = new URL(url);
      expect(parsed.origin).toBe(ORIGIN);
      expect(parsed.pathname.startsWith(SCOPE)).toBe(true);
      return parsed.pathname.slice(SCOPE.length);
    });
    // The 3D face's code is left out too: it is of no use without the model, which is never kept offline.
    const built = listFiles(dist).filter(
      (file) => file !== 'sw.js' && !/^workbox-[\w-]+\.js$/.test(file) && !/face-scene-/.test(file),
    );
    expect([...shell].sort()).toEqual([...built].sort());
    for (const file of shell) expect(file).not.toMatch(/api|health/i);
    const writesAfterInstall = worker.caches.writes.length;

    // Online: every API request passes the worker untouched to the listener, twice, and is never stored.
    for (const round of [1, 2]) {
      for (const { path, init } of API_REQUESTS) {
        const outcome = await worker.fetch(path, init);
        expect(outcome.handled, `${init.method} ${path} round ${round}`).toBe(false);
        const response = await outcome.response;
        expect(response.status).toBe(200);
      }
    }
    expect(net.seen.filter((line) => /\/api\/|\/health/.test(line))).toHaveLength(API_REQUESTS.length * 2);
    expect(worker.caches.writes).toHaveLength(writesAfterInstall);
    expect((await worker.caches.urls()).filter((url) => /\/api\/|\/health/.test(url))).toEqual([]);

    // A page load of a screen while online is the shell; the screen's data still comes from the API.
    const online = await worker.fetch('/ui/calls/abc', { navigate: true });
    expect(online.handled).toBe(true);
    expect(await (await online.response).text()).toBe(readFileSync(join(dist, 'index.html'), 'utf8'));

    // Offline.
    net.goOffline();
    const before = net.seen.length;

    // The app still opens: every screen address, and the shell's own files, come from the cache.
    for (const path of ['/ui/', '/ui/live', '/ui/calls/abc', '/ui/settings/setup']) {
      const page = await worker.fetch(path, { navigate: true });
      expect(page.handled, path).toBe(true);
      const response = await page.response;
      expect(response.status, path).toBe(200);
      expect(await response.text(), path).toBe(readFileSync(join(dist, 'index.html'), 'utf8'));
    }
    for (const file of shell) {
      const asset = await worker.fetch(`${SCOPE}${file}`);
      expect(asset.handled, file).toBe(true);
      expect((await asset.response).status, file).toBe(200);
    }
    expect(net.seen.length).toBe(before);

    // Nothing the app reads is there: each API request goes to the (absent) network and fails, as it
    // would with no worker at all, instead of an old answer.
    for (const { path, init } of API_REQUESTS) {
      const outcome = await worker.fetch(path, init);
      expect(outcome.handled, path).toBe(false);
      await expect(outcome.response, path).rejects.toThrow(TypeError);
    }
    expect(worker.caches.writes).toHaveLength(writesAfterInstall);

    // The app the worker opened asks the install, gets no answer, and shows the offline screen.
    const win = Object.assign(new EventTarget(), {
      navigator: { onLine: true },
      setTimeout: (() => 0) as unknown as Window['setTimeout'],
      clearTimeout: vi.fn(),
    });
    const reachability = createReachability({
      win,
      fetch: async (input) => (await worker.fetch(String(input))).response,
    });
    expect(reachability.offline()).toBe(false);
    await reachability.check();
    expect(reachability.offline()).toBe(true);

    const host = new URL(ORIGIN).host;
    const markup = renderToStaticMarkup(createElement(OfflineScreen, { host, onRetry: () => {} }));
    expect(markup).toContain('<h1 class="offline-title">Offline</h1>');
    expect(markup).toContain(`the install at <strong class="mono offline-host">${host}</strong>`);
    expect(markup).toContain('never kept on this device');
    expect(markup).toContain('Try again');
    // The install's address is text, never markup.
    const hostile = renderToStaticMarkup(createElement(OfflineScreen, { host: '<img src=x>', onRetry: () => {} }));
    expect(hostile).not.toContain('<img');
    expect(hostile).toContain('&lt;img src=x&gt;');
    reachability.stop();
  });
});
