// Meet page fixtures in a real DOM (PANT-2802). A headless Chromium serves a fixture file at the Meet
// origin with every other request refused, so `meetPage` and `googleMeet` run their real locators and
// in-page code against it. The browser has no profile and no Google session, and never reaches Google.
//
// A fixture is a page state, not a meeting: the test says which state follows a click (`onClick`) or
// shows the next one itself (`show`), the way the far side of a call would change the page.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type Browser, type BrowserContext, chromium, type Page } from 'playwright-core';

const DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'meet');

export const MEET_LINK = 'https://meet.google.com/abc-defg-hij';

export type Provenance = 'recorded' | 'synthetic';

/** A fixture by id: the recorded page when there is one, else the hand-written stand-in. */
export function meetFixture(id: string): { id: string; provenance: Provenance; html: string } {
  for (const provenance of ['recorded', 'synthetic'] as const) {
    const file = join(DIR, provenance, `${id}.html`);
    if (existsSync(file)) return { id, provenance, html: readFileSync(file, 'utf8') };
  }
  throw new Error(`no Meet fixture ${id}`);
}

const NO_BROWSER =
  'No Chromium for the Meet page fixtures. Run `npx playwright-core install chromium-headless-shell`, or set CARDEA_MEET_CHROMIUM to a Chromium binary.';

/** The Chromium to run fixtures in: the one named by the environment, Playwright's own, or any in its cache. */
export function fixtureChromium(): string {
  const named = process.env.CARDEA_MEET_CHROMIUM || process.env.CARDEA_UI_E2E_CHROMIUM;
  if (named) return named;
  const own = chromium.executablePath();
  if (own && existsSync(own)) return own;
  const cache = process.env.PLAYWRIGHT_BROWSERS_PATH || join(homedir(), '.cache', 'ms-playwright');
  const found: string[] = [];
  if (existsSync(cache)) {
    for (const entry of readdirSync(cache).sort().reverse()) {
      for (const [prefix, path] of [
        ['chromium_headless_shell-', ['chrome-headless-shell-linux64', 'chrome-headless-shell']],
        ['chromium_headless_shell-', ['chrome-linux', 'headless_shell']],
        ['chromium-', ['chrome-linux64', 'chrome']],
        ['chromium-', ['chrome-linux', 'chrome']],
      ] as const) {
        const file = join(cache, entry, ...path);
        if (entry.startsWith(prefix) && existsSync(file)) found.push(file);
      }
    }
  }
  if (found[0]) return found[0];
  throw new Error(NO_BROWSER);
}

let shared: Promise<Browser> | undefined;
let holders = 0;

/** One browser for every caller in this process; `releaseFixtureBrowser` closes it when the last one lets go. */
export function acquireFixtureBrowser(): Promise<Browser> {
  holders += 1;
  shared ??= chromium.launch({ headless: true, executablePath: fixtureChromium(), args: ['--disable-gpu'] });
  return shared;
}

export async function releaseFixtureBrowser(): Promise<void> {
  holders -= 1;
  if (holders > 0 || !shared) return;
  const browser = shared;
  shared = undefined;
  await (await browser).close().catch(() => {});
}

export interface FixtureScript {
  /** The fixture the Meet link shows. */
  start: string;
  /** What a click on a button with this label (a case-insensitive pattern) does: show another fixture. */
  onClick?: { label: string; show: string }[];
}

export interface FixtureContext {
  context: BrowserContext;
  /** Requests for the Meet page so far. */
  navigations(): number;
  /** Requests refused because they were for anything else. */
  refused(): number;
  /** Replaces the page with another fixture, as Meet does when the call changes. */
  show(id: string): Promise<void>;
  /** Adds a caption row: a copy of a row already on the page with this speaker and text. */
  caption(speaker: string, text: string): Promise<void>;
  /** The labels of the buttons clicked so far. */
  clicks(): Promise<string[]>;
  page(): Page | undefined;
}

// The functions below run inside the page. The test build has no DOM library, so they see only this much of it.
interface PageNode {
  textContent: string | null;
  parentElement: PageNode | null;
  getAttribute(name: string): string | null;
  closest(selector: string): PageNode | null;
  querySelector(selector: string): PageNode | null;
  cloneNode(deep: boolean): PageNode;
  append(node: PageNode): void;
  replaceWith(node: PageNode): void;
}
declare const window: { top: unknown; cardeaFixture: { clicks: string[]; show(html: string): void } };
declare const document: PageNode & {
  body: PageNode;
  adoptNode(node: PageNode): PageNode;
  addEventListener(type: 'click', listener: (event: { target: PageNode | null }) => void, capture: boolean): void;
};
declare const DOMParser: new () => { parseFromString(html: string, type: 'text/html'): { body: PageNode } };

function driver({ transitions }: { transitions: { label: string; html: string }[] }) {
  if (window.top !== window) return;
  const show = (html: string) => {
    const next = new DOMParser().parseFromString(html, 'text/html');
    document.body.replaceWith(document.adoptNode(next.body));
  };
  const clicks: string[] = [];
  window.cardeaFixture = { clicks, show };
  document.addEventListener(
    'click',
    (event) => {
      const hit = event.target?.closest?.('button, [role="button"], [role="menuitem"]');
      if (!hit) return;
      const label = (hit.getAttribute('aria-label') ?? hit.textContent ?? '').trim().replace(/\s+/g, ' ');
      clicks.push(label);
      const next = transitions.find((t) => new RegExp(t.label, 'i').test(label));
      if (next) show(next.html);
    },
    true,
  );
}

/** A browser context whose only page source is the fixtures. */
export async function fixtureContext(browser: Browser, script: FixtureScript): Promise<FixtureContext> {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  let navigations = 0;
  let refused = 0;
  await context.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (url.origin + url.pathname === MEET_LINK && route.request().resourceType() === 'document') {
      navigations += 1;
      return route.fulfill({ contentType: 'text/html; charset=utf-8', body: meetFixture(script.start).html });
    }
    refused += 1;
    return route.abort();
  });
  await context.addInitScript(driver, {
    transitions: (script.onClick ?? []).map(({ label, show }) => ({ label, html: meetFixture(show).html })),
  });
  const page = () => context.pages()[0];
  const onPage = async <T, A>(fn: (arg: A) => T, arg: A): Promise<T> => {
    const current = page();
    if (!current) throw new Error('no fixture page is open');
    return (await current.evaluate(fn as never, arg as never)) as T;
  };
  return {
    context,
    navigations: () => navigations,
    refused: () => refused,
    show: (id) => onPage((html: string) => window.cardeaFixture.show(html), meetFixture(id).html),
    caption: (speaker, text) =>
      onPage(
        ([who, said]: [string, string]) => {
          // The same selectors the joiner reads captions with: a page whose rows they miss cannot be spoken into.
          const row = document.querySelector('.nMcdL, [data-caption-id]');
          if (!row?.parentElement) throw new Error('the page has no caption row to copy');
          const copy = row.cloneNode(true);
          const name = copy.querySelector('.NWpY1d, [data-speaker-name]');
          const line = copy.querySelector('.ygicle, [data-caption-text]');
          if (!name || !line) throw new Error('the caption row has no speaker or text element');
          name.textContent = who;
          line.textContent = said;
          row.parentElement.append(copy);
        },
        [speaker, text] as [string, string],
      ),
    clicks: () => onPage(() => [...window.cardeaFixture.clicks], undefined),
    page,
  };
}
