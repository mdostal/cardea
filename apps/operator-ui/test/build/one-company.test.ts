// @vitest-environment node
// s51-page-knows-its-company (PANT-4907): one address may serve several companies, each below its own path. An address
// written from the root, or a stored name without the company's ending, would mix two of them. `src/api/place.ts` makes
// both; this looks for everything that goes around it. What is listed here is allowed for the reason beside it.
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const src = fileURLToPath(new URL('../../src', import.meta.url));

/** Not part of the operator page: the panel in Google Meet, the demo and the face on the website, each a page alone. */
const OTHER_PAGES = /^(panel|demo|site-face)\//;
const HELPER = 'api/place.ts';

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? files(join(dir, entry.name)) : [join(dir, entry.name)],
  );
}

const sources = files(src)
  .map((file) => ({ name: relative(src, file), text: readFileSync(file, 'utf8') }))
  .filter(({ name }) => /\.tsx?$/.test(name) && !OTHER_PAGES.test(name) && name !== HELPER)
  // Whole lines of comment say what an address is; they ask nothing.
  .map(({ name, text }) => ({ name, text: text.replace(/^\s*(\/\/|\/?\*).*$/gm, '') }));

function found(pattern: RegExp, text: string): string[] {
  return [...text.matchAll(pattern)].map((match) => match[0].replace(/\s+/g, ' ').trim());
}
const everywhere = (pattern: RegExp) =>
  sources.flatMap(({ name, text }) => found(pattern, text).map((what) => `${name}: ${what}`));

/** The rules, each as what is NOT allowed. */
const STORAGE =
  /\b(?:localStorage|sessionStorage|indexedDB|cookieStore|document\.cookie|BroadcastChannel|caches\.\w+)\b/g;
/** A route of the service in quotes that is neither the name of a route nor given to the helper. */
const ROOT_ROUTE = /^.*["'`]\/(?:api|health|door|ui)(?:[/?"'`]).*$/gm;
const NAMED_ROUTE = /^export const [A-Z_]+_(?:ROUTE|PATH) = '\/[\w/-]+';$/;
/** What opens a connection or another page, with the start of what it is given. */
const OPENS =
  /(?:(?:\b(?:doFetch|fetch|fetchEventSource|sendBeacon)|new (?:WebSocket|EventSource|Worker|SharedWorker)|window\.open|location\.(?:assign|replace))\(|new XMLHttpRequest|location\.href =|\.register\((?=\s*["'`]))\s*[^\n]*/g;

describe('PANT-4907 nothing goes around the company of the page', () => {
  it('stores only through the helper', () => {
    expect(sources.length).toBeGreaterThan(200);
    expect(everywhere(STORAGE)).toEqual([]);
    // The storage itself is handed to the two that name what they keep: the sign-in, and the lease between tabs.
    const raw = sources.filter(({ text }) => /\bbrowserStorage\(\)/.test(text)).map(({ name }) => name);
    expect(raw.sort()).toEqual(['api/shared-stream.ts', 'main.tsx']);
    // What the companies share is the person's, not a company's.
    const common = sources
      .filter(({ text }) => /import \{[^}]*\bshared\b[^}]*\} from '[^']*\/place'/.test(text))
      .map(({ name }) => name);
    expect(common.sort()).toEqual([
      'app/InstallCard.tsx',
      'app/Shortcuts.tsx',
      // Which company was used last.
      'app/companies.tsx',
      'app/theme.ts',
      'notify/permission.ts',
    ]);
  });

  it('names a lock and a window for its company', () => {
    expect(everywhere(/\.request\([A-Z_]+/g)).toEqual([]);
    expect(everywhere(/\.request\(\s*ownName\(\w+\)/g)).toEqual([
      'api/shared-stream.ts: .request(ownName(ALERTS_KEEPER)',
    ]);
    expect(everywhere(/window\.name\b[^\n]*/g)).toEqual(['app/Shell.tsx: window.name === ownName(POPOUT_NAME);']);
  });

  it('writes no address of the service from the root', () => {
    const bare = everywhere(ROOT_ROUTE).filter((line) => {
      const text = line.slice(line.indexOf(': ') + 2);
      return !NAMED_ROUTE.test(text) && !/\b(?:address|live|post(?:<[^>]*>)?)\(\s*[`']\//.test(text);
    });
    expect(bare).toEqual([
      // The rows of the companies: each is the start of another company's page.
      'app/companies.tsx: const url = `/ui/c/${to}${samePart(path, (pattern, at) => matchRoute(parser, pattern, at)[0])}`;',
      'app/companies.tsx: href={`/ui/c/${tag}/`}',
      // Takes addresses OUT of a text that is copied; both kinds of path begin with it.
      "records/notes-text.ts: export function withoutInstallLinks(text: string, origin: string, base = '/ui'): string {",
    ]);
    // Leaves the company's path behind in the router.
    expect(everywhere(/(?:href|to|navigate\()[=({]*["'`]~[^\n]*/g)).toEqual([]);
    // A plain link has no company; the ones inside the page are the router's.
    expect(
      everywhere(/<(?:a|form|img|audio|video|iframe|script|link)\b[^>]*?\b(?:href|src|action)=["']\/[^"']*/g),
    ).toEqual([]);
  });

  it('gives every connection and every window an address of the helper', () => {
    const rest = everywhere(OPENS).filter((line) => !/\(\s*(?:address|dictationSocketUrl|voiceSocketUrl)\(/.test(line));
    expect(rest.sort()).toEqual(
      [
        // The type and the default of a fetch that is passed on.
        'api/client.ts: fetch(...args));',
        'api/person.ts: fetch(...args));',
        'api/session.ts: fetch(...args)): Promise<void> {',
        'api/session.ts: fetch(...args),',
        'app/reachability.ts: fetch(...args));',
        // The address's own calls, one of the constants of that file, and what the helper gave for a company's.
        'api/door.ts: doFetch(route, {',
        'api/door.ts: doFetch(input, init);',
        'api/door.ts: fetch(...args));',
        // The one sign-in of the address, else the install's.
        'api/session.ts: doFetch(atDoor() ? DOOR_SESSION_ROUTE : address(SESSION_ROUTE), {',
        // Another company of the address, made from its tag.
        'app/companies.tsx: location.assign(url);',
        'app/companies.tsx: location.replace(url);',
        // `url` is made two lines above it, by the helper.
        'api/events.ts: fetchEventSource(url, {',
        // `target` is `address(PROBE_PATH)` unless signed out at the shared address (liveness only).
        'app/reachability.ts: doFetch(target, {',
        // The worker of an install's own page; none is registered for a company (`main.tsx`).
        'app/service-worker.ts: .register(`${base}/sw.js`, { scope: `${base}/` })',
        // Windows of this page: `base` is the router's, so it begins with the company.
        'app/Shell.tsx: window.open(`${base}${LIVE_PATH}`, ownName(POPOUT_NAME), POPOUT_FEATURES);',
        "screen/route.tsx: window.open(`${base}${screenPath(slug, id)}`, '_blank', 'noopener');",
        // Other people's sites.
        'app/AddOrganisation.tsx: location.assign(url);',
        'app/ApproveHere.tsx: location.assign(url);',
        'screens/GoogleConnect.tsx: location.assign(url);',
        "screens/FlayrAccount.tsx: window.open(started.verification_uri_complete, '_blank', 'noopener,noreferrer');",
        "meetings/open.ts: window.open(link, '_blank', 'noopener,noreferrer');",
        "meetings/open.ts: window.open(`tel:${number}${digits === '' ? '' : `,,${encodeURIComponent(digits)}`}`, '_self');",
      ].sort(),
    );
    const events = sources.find(({ name }) => name === 'api/events.ts')?.text ?? '';
    expect(events).toMatch(/const url = address\(`/);
    const reachability = sources.find(({ name }) => name === 'app/reachability.ts')?.text ?? '';
    expect(reachability).toMatch(/address\(PROBE_PATH\)/);
  });

  it('would see each of these', () => {
    const bad = [
      [STORAGE, "window.localStorage.getItem('x')"],
      [STORAGE, "sessionStorage['x'] = 1"],
      [STORAGE, "new BroadcastChannel('x')"],
      [ROOT_ROUTE, "  const url = '/api/v1/new';"],
      [ROOT_ROUTE, '  const url = `/health?now`;'],
      [OPENS, "  fetch('/api/v1/new')"],
      [OPENS, "  new WebSocket('/x')"],
      [OPENS, "  window.location.href = '/ui/home'"],
    ] as const;
    for (const [rule, line] of bad) expect(found(rule, line), line).toHaveLength(1);
  });
});
