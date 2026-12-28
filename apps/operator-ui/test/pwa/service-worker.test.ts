// @vitest-environment node
// UI.88: the generated service worker precaches the built shell and nothing else. It has no runtime
// caching rule, so a request under /api/ is never cached or answered from a cache, and the one
// route it adds (the navigation fallback) skips /api/.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { buildApp, listFiles } from '../support/build';

let dist = '';
let worker = '';

beforeAll(async () => {
  dist = await buildApp();
  worker = readFileSync(join(dist, 'sw.js'), 'utf8');
}, 120_000);

describe('UI.88 service worker', () => {
  it('shell only; the api is never cached', () => {
    const precache = /precacheAndRoute\((\[.*?\])\s*,/s.exec(worker)?.[1] ?? '';
    const urls = [...precache.matchAll(/url:"([^"]+)"/g)].map((match) => match[1] as string);
    expect(urls.length).toBeGreaterThan(0);

    // Every entry is a file of the build, and every file of the build is an entry except the worker and the 3D
    // face's code (PANT-3421), which is of no use without the model, and that is never kept offline.
    const files = listFiles(dist).filter((file) => !/face-scene-/.test(file));
    const runtime = files.filter((file) => file === 'sw.js' || /^workbox-[\w-]+\.js$/.test(file));
    expect(runtime).toHaveLength(2);
    expect([...urls].sort()).toEqual(files.filter((file) => !runtime.includes(file)).sort());
    for (const url of urls) {
      expect(url).not.toMatch(/^(\/|[a-z]+:)/i);
      expect(url).not.toMatch(/api/i);
    }

    // One route only: the navigation fallback to index.html, with /api/ on its deny list.
    const routes = worker.match(/registerRoute\(/g) ?? [];
    expect(routes).toHaveLength(1);
    expect(worker).toMatch(
      /registerRoute\(new \w+\.NavigationRoute\(\w+\.createHandlerBoundToURL\("index\.html"\),\{denylist:\[\/\^\\\/api\\\/\/\]\}\)\)/,
    );
    // No runtime caching strategy, no cache of its own beyond the precache.
    expect(worker).not.toMatch(/NetworkFirst|CacheFirst|StaleWhileRevalidate|NetworkOnly|CacheOnly|ExpirationPlugin/);
    expect(worker).not.toMatch(/caches\.open/);
    // A new version takes over at once (PANT-3554) and claims no window it did not already serve.
    expect(worker).not.toMatch(/clientsClaim/);
    expect(worker.match(/skipWaiting\(\)/g)).toHaveLength(1);
    expect(worker).not.toMatch(/SKIP_WAITING/);

    // The imported scripts: notifications, and telling the open windows of a new version. Nothing else.
    expect([...worker.matchAll(/importScripts\(("[^)]*")\)/g)].map((match) => match[1])).toEqual([
      '"notify-sw.js","update-sw.js"',
    ]);
    const update = readFileSync(join(dist, 'update-sw.js'), 'utf8').replace(/^\s*\/\/.*$/gm, '');
    expect(update.match(/addEventListener\('(\w+)'/g)).toEqual(["addEventListener('activate'"]);
    expect(update).not.toMatch(/fetch|caches|importScripts/);
    const notify = readFileSync(join(dist, 'notify-sw.js'), 'utf8').replace(/^\s*\/\/.*$/gm, '');
    expect(notify.match(/addEventListener\('(\w+)'/g)).toEqual([
      "addEventListener('push'",
      "addEventListener('notificationclick'",
    ]);
    expect(notify).not.toMatch(/fetch|caches|importScripts/);

    // The bundle registers it from the app's base (`src/app/service-worker.ts`), not a generated
    // `registerSW.js` that a deep link would ask for relative to the page (PANT-3321).
    expect(existsSync(join(dist, 'registerSW.js'))).toBe(false);
  });
});
