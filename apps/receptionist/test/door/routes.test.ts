// Which calls of a company the shared page passes on (PANT-4909): every route of the full listener is decided on, one
// way or the other, and an address that two programs could read in two ways is refused before it is looked at.
import { describe, expect, it } from 'vitest';
import {
  companyPath,
  decide,
  oddPath,
  PASSED_ROUTES,
  REFUSED_OPERATIONS,
  REFUSED_ROUTES,
} from '../../src/door/routes.js';
import { operatorRoutes } from '../../src/http/operator.js';
import { operations } from '../../src/operations/index.js';
import { ask, company, door, doorStore, join2, signIn } from './support.js';

const OPERATION = '/api/v1/operations/';

/** What the lists say to a route of the listener: `pass`, `refuse`, or nothing. */
function decided({ method, url }: { method: string; url: string }): 'pass' | 'refuse' | undefined {
  if (url.startsWith(OPERATION))
    return Object.hasOwn(REFUSED_OPERATIONS, url.slice(OPERATION.length)) ? 'refuse' : 'pass';
  if (PASSED_ROUTES.some((route) => route.method === method && route.url === url)) return 'pass';
  // Only these two methods are ever passed on.
  if (Object.hasOwn(REFUSED_ROUTES, `${method} ${url}`) || !['GET', 'POST'].includes(method)) return 'refuse';
  return undefined;
}

describe('the routes of a company', () => {
  it('every route of the full listener is on one of the two lists, and every line of them is a route', async () => {
    const one = await company('one', 'Marigold');
    const routes = operatorRoutes(one.app);
    expect(routes.length).toBeGreaterThan(300);
    expect(routes.filter((route) => decided(route) === undefined)).toEqual([]);
    const known = new Set(routes.map(({ method, url }) => `${method} ${url}`));
    expect(PASSED_ROUTES.map(({ method, url }) => `${method} ${url}`).filter((key) => !known.has(key))).toEqual([]);
    expect(Object.keys(REFUSED_ROUTES).filter((key) => !known.has(key))).toEqual([]);
    for (const name of Object.keys(REFUSED_OPERATIONS)) expect(operations.get(name), name).toBeDefined();
    // A new one is noticed.
    expect(decided({ method: 'POST', url: '/api/v1/ui/something-new' })).toBeUndefined();
    expect(decide('POST', '/api/v1/ui/something-new')).toBeUndefined();
  });

  it('a refused route never reaches the company, and says where it is done', async () => {
    const one = await company('one', 'Marigold');
    const store = doorStore();
    const { tag } = await join2(store, one);
    const gate = await door(store);
    const { token } = await signIn(gate);
    const before = one.seen.length;
    const refused = [
      ...Object.entries(REFUSED_ROUTES).filter(([key]) => key.includes('/api/')),
      ...Object.entries(REFUSED_OPERATIONS).map(([name, why]) => [`POST ${OPERATION}${name}`, why]),
    ] as [string, string][];
    for (const [key, why] of refused) {
      const [method = '', path = ''] = key.split(' ');
      const answer = await ask(gate.url, `/ui/c/${tag}${path}`, {
        method,
        token,
        ...(method === 'POST' ? { body: {} } : {}),
      });
      expect(answer.status, key).toBe(403);
      expect(answer.json().error, key).toEqual({ code: 'not_through_door', message: why });
      expect(why, key).toMatch(/\.$/);
    }
    for (const [method, path] of [
      ['POST', '/api/v1/ui/something-new'],
      ['GET', '/api/v1/operations/receptionist.list'],
      ['PUT', '/api/v1/status'],
      ['HEAD', '/api/v1/status'],
      ['GET', '/api/v1/ui/voice'],
    ] as const)
      expect((await ask(gate.url, `/ui/c/${tag}${path}`, { method, token })).status, path).toBe(404);
    expect(one.seen.length).toBe(before);
  });

  it('an odd path is refused before it is matched', async () => {
    const one = await company('one', 'Marigold');
    const store = doorStore();
    const { tag } = await join2(store, one);
    const gate = await door(store);
    const { token } = await signIn(gate);
    const before = one.seen.length;
    for (const rest of [
      '/api/v1/%73tatus',
      '/%61pi/v1/status',
      '//api/v1/status',
      '/api//v1/status',
      '/api/v1\\status',
      '/api/v1/status;a=1',
      '/api/v1/../v1/status',
      '/api/v1/./status',
      '/api/v1/status/..',
      '/x/../api/v1/status',
      '/api/live/a%2Fb/camera',
      '/api/live/%2e%2e/camera',
      '/api/live/a%3a1/camera',
      '/api/v1/calls/studio/%00/recording',
    ])
      expect((await ask(gate.url, `/ui/c/${tag}${rest}`, { token })).status, rest).toBe(400);
    expect((await ask(gate.url, `/ui/%63/${tag}/api/v1/status`, { token })).status).toBe(400);
    expect(one.seen.length).toBe(before);
    // The one escape a page needs: the colon in the number of a conversation. It goes on as it came.
    expect((await ask(gate.url, `/ui/c/${tag}/api/live/talk%3A0001/camera`, { token })).text).toBe('camera Marigold');
    expect(one.seen.at(-1)?.url).toBe('/api/live/talk%3A0001/camera');
    // A screen's own address is the page's to read.
    expect((await ask(gate.url, `/ui/c/${tag}/contacts/a%2Bb`)).status).toBe(200);
  });

  it('reads the company from the whole beginning of the path only', () => {
    expect(companyPath('/ui/c/abcdefgh1234/api/v1/status')).toEqual({ tag: 'abcdefgh1234', rest: '/api/v1/status' });
    for (const path of [
      '/ui/c/abcdefgh123/api',
      '/ui/c/ABCDEFGH1234/api',
      '/x/ui/c/abcdefgh1234/api',
      '/ui/c/abcdefgh1234',
    ])
      expect(companyPath(path), path).toBeUndefined();
    expect(oddPath('/ui/c/abcdefgh1234/api/live/a%3Ab/room')).toBe(false);
    expect(oddPath('/api/é')).toBe(true);
  });
});
