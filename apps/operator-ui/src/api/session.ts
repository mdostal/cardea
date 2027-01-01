// The token holder. `createMemorySession` keeps it in memory only (tests and `vite dev`);
// `createBrowserSession` below is the signed-in browser. The token is only ever sent in the
// `Authorization` header: never a URL, a cookie or a log.

import { address, atDoor } from './place';

export interface Session {
  token(): string | null;
  set(token: string): void;
  clear(): void;
  /** Called on every change; returns the unsubscribe function. */
  subscribe(listener: () => void): () => void;
}

export function createMemorySession(initial: string | null = null): Session {
  let current = initial;
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const listener of listeners) listener();
  };
  return {
    token: () => current,
    set(token) {
      current = token;
      notify();
    },
    clear() {
      if (current === null) return;
      current = null;
      notify();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

// Signing in (ui-auth-session). The browser posts the pairing code from `cardea ui pair` to
// `POST /api/v1/ui/session` in the JSON body and gets a `ui` token back. The session keeps it in
// memory and in `sessionStorage` (gone when the tab closes), or in `localStorage` when "stay signed
// in on this device" was ticked (30 days). Signing out revokes the token on the server first.

export const SESSION_ROUTE = '/api/v1/ui/session';
/** The one sign-in where an address serves several companies (s51). */
export const DOOR_SESSION_ROUTE = '/door/v1/session';
export const STORAGE_KEY = 'cardea.ui.session';
/** Where one address serves several companies, one sign-in stands for all of them (s51, D252). */
export const DOOR_STORAGE_KEY = 'cardea.door.session';
const NO_LOCAL_EXPIRY = '9999-12-31T23:59:59.000Z';

/** The number of a device's session in the company of the page: at an address for several, the same digits (s51). */
export const idInCompany = (id: string): string => (atDoor() ? id.replace(/^dev_/, 'ui_') : id);

/** What the session route returns, less the scopes and receptionists the screens ask for themselves. */
export interface SignedIn {
  token: string;
  /** The session id (`ui_…`), used to revoke it. */
  id: string;
  expires_at: string;
}

export interface BrowserSession extends Session {
  /** The id of the signed-in session, or null. */
  id(): string | null;
  /** Keeps a new sign-in: in `localStorage` when `remember`, otherwise in `sessionStorage`. */
  signedIn(record: SignedIn, remember: boolean): void;
}

export interface BrowserStorage {
  session: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
  local: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
}

function parseRecord(text: string | null, over: (record: SignedIn) => boolean): SignedIn | null {
  if (!text) return null;
  try {
    const value = JSON.parse(text) as Partial<SignedIn>;
    if (typeof value.token !== 'string' || typeof value.id !== 'string' || typeof value.expires_at !== 'string') {
      return null;
    }
    return over(value as SignedIn) ? null : (value as SignedIn);
  } catch {
    return null;
  }
}

/** A session that survives a reload (and, with "stay signed in", the browser closing). */
export function createBrowserSession(storage: BrowserStorage, now: () => number = Date.now): BrowserSession {
  const door = atDoor();
  const key = door ? DOOR_STORAGE_KEY : STORAGE_KEY;
  // There each use makes the sign-in last longer, which the page is not told: only the answer 401 ends it.
  const over = (record: SignedIn) => !door && Date.parse(record.expires_at) <= now();
  const forget = () => {
    storage.session.removeItem(key);
    storage.local.removeItem(key);
  };
  let current = parseRecord(storage.session.getItem(key), over) ?? parseRecord(storage.local.getItem(key), over);
  if (current === null) forget();
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const listener of listeners) listener();
  };
  return {
    token: () => (current && !over(current) ? current.token : null),
    id: () => current?.id ?? null,
    set(token) {
      // Memory only, with no expiry of its own: the server decides when the token stops working.
      current = { token, id: current?.id ?? '', expires_at: current?.expires_at ?? NO_LOCAL_EXPIRY };
      notify();
    },
    signedIn(record, remember) {
      forget();
      (remember ? storage.local : storage.session).setItem(key, JSON.stringify(record));
      current = { token: record.token, id: record.id, expires_at: record.expires_at };
      notify();
    },
    clear() {
      forget();
      if (current === null) return;
      current = null;
      notify();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

export type SignInResult = { ok: true; record: SignedIn } | { ok: false; message: string };

const DOOR_SIGN_IN_FAILED = 'Signing in did not work. Make a new code on the computer Cardea runs on.';
const SIGN_IN_FAILED =
  'Signing in did not work. On the computer Cardea runs on, open Devices and press Add a device for a new code.';

/** Whether the page was opened on the computer itself; another device is never asked about. */
export function onThisComputer(hostname: string): boolean {
  return hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '[::1]';
}

/** Signs in without a code on the computer Cardea runs on (PANT-3561); the server decides whether it may. */
export function signInHere(input: { installed?: boolean }, doFetch?: typeof fetch): Promise<SignInResult> {
  return postSignIn({ this_computer: true, ...(input.installed === true ? { installed: true } : {}) }, doFetch);
}

/** How long the page waits for `completeHere` before it opens anyway. */
const HERE_WAIT_MS = 1500;

/**
 * On the computer Cardea runs on, brings a session from before a receptionist was made up to date (PANT-3650), so
 * nothing is refused that a new sign-in would allow. It never fails: the page then opens as it was.
 */
export async function completeHere(token: string, doFetch: typeof fetch = (...args) => fetch(...args)): Promise<void> {
  await doFetch(address('/api/v1/ui/here'), {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: '{}',
    credentials: 'omit',
    cache: 'no-store',
    referrerPolicy: 'no-referrer',
    signal: AbortSignal.timeout(HERE_WAIT_MS),
  }).catch(() => undefined);
}

/**
 * Exchanges a pairing code for a token. The code goes in the JSON body only; the request carries no
 * cookie and no referrer, and the answer's message is the server's fixed text.
 */
export function exchangePairingCode(
  input: { code: string; device?: string; remember: boolean; installed?: boolean },
  doFetch?: typeof fetch,
): Promise<SignInResult> {
  const body: Record<string, unknown> = { code: input.code.trim(), remember: input.remember };
  if (input.device?.trim()) body.device = input.device.trim();
  if (input.installed === true) body.installed = true;
  return postSignIn(body, doFetch);
}

async function postSignIn(
  body: Record<string, unknown>,
  doFetch: typeof fetch = (...args) => fetch(...args),
): Promise<SignInResult> {
  let response: Response;
  try {
    response = await doFetch(atDoor() ? DOOR_SESSION_ROUTE : address(SESSION_ROUTE), {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(body),
      credentials: 'omit',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
    });
  } catch {
    return { ok: false, message: 'The operator listener did not answer.' };
  }
  let answer: unknown;
  try {
    answer = await response.json();
  } catch {
    answer = undefined;
  }
  const value = (typeof answer === 'object' && answer !== null ? answer : {}) as Record<string, unknown>;
  if (
    response.ok &&
    typeof value.token === 'string' &&
    typeof value.id === 'string' &&
    typeof value.expires_at === 'string'
  ) {
    return { ok: true, record: { token: value.token, id: value.id, expires_at: value.expires_at } };
  }
  const error = value.error as { message?: unknown } | undefined;
  return {
    ok: false,
    message: typeof error?.message === 'string' ? error.message : atDoor() ? DOOR_SIGN_IN_FAILED : SIGN_IN_FAILED,
  };
}
