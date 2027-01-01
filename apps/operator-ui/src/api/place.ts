// Where this page is, and so whose it is (s51, D253). Cardea's page is served at two kinds of address: `/ui/`, the page
// of one install, and `/ui/c/<tag>/`, one company of several behind one address. Only the path says which company it is.
//
// Every address the page asks and every name it stores under goes through this file. There an address begins with
// the company's own path and a stored name ends with its tag; under `/ui/` both are what they always were. A call or a
// name that goes around it would mix two companies, so `test/build/one-company.test.ts` looks for them in the source.

const UI = /^\/ui(?=\/|$)/;
const COMPANY = /^\/ui\/c\/([a-z0-9]{12})(?=\/|$)/;

const here = (): string => globalThis.location?.pathname ?? '';

/** The tag of the company this page belongs to; null for an install's own page. */
export function companyTag(path: string = here()): string | null {
  return COMPANY.exec(path)?.[1] ?? null;
}

/** What every screen's address begins with; empty in `vite dev` and the browser smoke, which serve the app at `/`. */
export function pageBase(path: string = here()): string {
  return COMPANY.exec(path)?.[0] ?? UI.exec(path)?.[0] ?? '';
}

/** The address of a route of the service, such as `/api/v1/ui/session` or `/health`, for the company of this page. */
export function address(route: string): string {
  return `${COMPANY.exec(here())?.[0] ?? ''}${route}`;
}

/** The same for a socket: `wss:` on https, `ws:` on http, on the page's own origin. */
export function socketAddress(route: string, at: Pick<Location, 'protocol' | 'host'> = window.location): string {
  return `${at.protocol === 'https:' ? 'wss:' : 'ws:'}//${at.host}${address(route)}`;
}

/** True where one address serves several companies: it says so in the page, and each company's path is one of its own. */
export function atDoor(): boolean {
  return (
    companyTag() !== null ||
    globalThis.document?.querySelector('meta[name="cardea-door"]')?.getAttribute('content') === '1'
  );
}

/** A name that belongs to one company: what is stored, a lock between tabs, a window. */
export function ownName(name: string): string {
  const tag = companyTag();
  return tag === null ? name : `${name}@${tag}`;
}

export interface Kept {
  get(name: string): string | null;
  set(name: string, value: string): void;
  remove(name: string): void;
}

const kept = (named: (name: string) => string): Kept => ({
  get: (name) => window.localStorage.getItem(named(name)),
  set: (name, value) => window.localStorage.setItem(named(name), value),
  remove: (name) => window.localStorage.removeItem(named(name)),
});

/** What this browser keeps for the company of the page. Each call throws where the browser refuses storage. */
export const own: Kept = kept(ownName);

/** What this browser keeps for the person, whichever company is open: the colours, the shortcuts, the tone, the app card. */
export const shared: Kept = kept((name) => name);

/** The browser's storage itself, for the two that name what they keep themselves: the sign-in and the alerts lease. */
export function browserStorage(): { session: Storage; local: Storage } {
  return { session: window.sessionStorage, local: window.localStorage };
}
