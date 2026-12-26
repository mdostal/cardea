// PANT-3520: reading a whole site. Every address, and every address a redirect names, stays on the site, passes the
// private-network guard and is asked of robots.txt; the most useful pages come first, at most 40. No network.
import { expect, it } from 'vitest';
import type { Get } from '../../src/knowledge/page.js';
import { readSite, SITE_MAX_MS, SITE_MAX_PAGES, type SitePage, siteAddress } from '../../src/knowledge/site.js';
import { parseRobots } from '../../src/knowledge/site-robots.js';
import { SITE, siteGet } from '../support/example-site.js';

async function reading(get: Get, address = SITE, going: () => Promise<boolean> = async () => true, now = () => 0) {
  const pages: SitePage[] = [];
  const waits: number[] = [];
  const result = await readSite(address, {
    get,
    now,
    sleep: async (ms) => void waits.push(ms),
    going,
    page: async (page) => void pages.push(page),
  });
  return { result, pages, waits };
}
const answer = (status: number, body = '', location?: string, contentType = 'text/html') => ({
  status,
  body: Buffer.from(body),
  contentType,
  location,
});

it('reads the eight pages of a site, the useful ones first, and nothing else', async () => {
  const { get, asked } = siteGet();
  const { result, pages } = await reading(get, 'www.example.com');
  expect(result).toEqual({ end: 'done' });
  expect(pages.map(({ url, state }) => [url.replace(SITE, ''), state])).toEqual([
    ['/', 'read'],
    ['/services', 'read'],
    ['/prices', 'read'],
    ['/faq', 'read'],
    ['/contact', 'read'],
    ['/about', 'read'],
    // Said in the list of pages, and not fetched.
    ['/private/plans', 'not_allowed'],
    ['/trust', 'read'],
    ['/news', 'read'],
  ]);
  expect(asked.filter((url) => /private|elsewhere|\?/.test(url))).toEqual([]);
  expect(new Set(asked).size).toBe(asked.length);
});

it('takes no redirect off the site, to a private address, to http or past robots.txt', async () => {
  for (const location of [
    '/private/x',
    'https://other.example.org/',
    'https://127.0.0.1/',
    'https://localhost/',
    'https://10.0.0.4/',
    'http://www.example.com/',
    'https://www.example.com:8443/',
  ]) {
    const asked: string[] = [];
    const get: Get = async (url) => {
      asked.push(url.pathname);
      return url.pathname === '/robots.txt'
        ? answer(200, 'User-agent: *\nDisallow: /private', undefined, 'text/plain')
        : answer(302, '', location);
    };
    const { result, pages } = await reading(get);
    expect(result, location).toMatchObject({ end: 'failed' });
    expect(pages.every(({ state }) => state !== 'read')).toBe(true);
    expect(asked, location).toEqual(['/robots.txt', '/']);
  }
});

it('refuses addresses that are not public before anything is fetched', async () => {
  const get: Get = async () => {
    throw new Error('nothing may be fetched');
  };
  for (const address of [
    '127.0.0.1',
    'https://localhost',
    'https://me:pw@www.example.com',
    'ftp://example.com',
    '::',
  ]) {
    const { result } = await reading(get, address);
    expect(result, address).toMatchObject({ end: 'failed', reason: expect.any(String) });
  }
  expect(siteAddress(' example.com/a ')).toBe('https://example.com/a');
});

it('does as robots.txt says, and reads nothing when it cannot be read', async () => {
  const shut: Get = async (url) =>
    url.pathname === '/robots.txt'
      ? answer(200, 'User-agent: *\nDisallow: /', undefined, 'text/plain')
      : answer(200, '<h1>x</h1>');
  expect((await reading(shut)).result).toMatchObject({ end: 'failed', reason: expect.stringContaining('robots.txt') });
  const broken: Get = async (url) => answer(url.pathname === '/robots.txt' ? 503 : 200, '<h1>x</h1>');
  expect((await reading(broken)).pages.filter(({ state }) => state === 'read')).toEqual([]);

  const rules = parseRobots(
    'User-agent: other\nDisallow: /\n\nUser-agent: *\nDisallow: /a\nAllow: /a/open\nDisallow: /*.php$\nCrawl-delay: 99',
  );
  const may = (path: string) => rules.allows(new URL(path, SITE));
  expect([may('/'), may('/a'), may('/a/open'), may('/x.php'), may('/x.phpx')]).toEqual([
    true,
    false,
    true,
    false,
    true,
  ]);
  expect(rules.delayMs).toBe(5000);
});

it('stops at 40 pages, when a person says so, and when it takes too long', async () => {
  const many: Get = async (url) => {
    if (url.pathname === '/robots.txt' || url.pathname === '/sitemap.xml') return answer(404);
    const links = Array.from({ length: 90 }, (_, i) => `<a href="/p${i}">x</a>`).join('');
    return answer(200, `<h1>x</h1><p>${url.pathname}</p>${links}`);
  };
  expect((await reading(many)).pages).toHaveLength(SITE_MAX_PAGES);

  let asked = 0;
  const stopped = await reading(many, SITE, async () => {
    asked += 1;
    return asked < 6;
  });
  expect(stopped.result).toEqual({ end: 'stopped' });
  expect(stopped.pages.length).toBeLessThan(6);

  let at = 0;
  const slow = await reading(many, SITE, undefined, () => (at += SITE_MAX_MS / 10));
  expect(slow.result).toEqual({ end: 'too_slow' });
  expect(slow.pages.length).toBeLessThan(SITE_MAX_PAGES);
});
