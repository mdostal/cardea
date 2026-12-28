import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { memoryLocation } from 'wouter/memory-location';
import { type BrowserStorage, createBrowserSession, SESSION_ROUTE, STORAGE_KEY } from '../../src/api/session';
import { App } from '../../src/app/App';
import { createFakeClient, defaultHandlers } from '../support/fake-client';
import { fakeServices } from '../support/render';

const CODE = 'ABCD-EFGH';
const TOKEN = 'ui_tok_sample_0123456789';
const ID = 'ui_0123456789abcdef';
const LATER = new Date(Date.now() + 12 * 3600_000).toISOString();

function memoryStorage() {
  const items = new Map<string, string>();
  return {
    items,
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
    removeItem: (key: string) => void items.delete(key),
  };
}

function storages() {
  const session = memoryStorage();
  const local = memoryStorage();
  return { session, local, storage: { session, local } satisfies BrowserStorage };
}

function fakeFetch() {
  return vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) =>
    Response.json({
      token: TOKEN,
      id: ID,
      expires_at: LATER,
      scopes: ['read', 'read_sensitive', 'write'],
      receptionists: ['studio'],
    }),
  );
}

function renderSignedOut(storage: BrowserStorage, fetch: typeof globalThis.fetch) {
  const session = createBrowserSession(storage);
  const services = fakeServices({ session });
  const location = memoryLocation({ path: '/live', record: true });
  render(<App services={services} location={location.hook} fetch={fetch} />);
  return { session, location };
}

describe('on the computer Cardea runs on (PANT-3561)', () => {
  function open(fetch: typeof globalThis.fetch) {
    const { local, storage } = storages();
    const session = createBrowserSession(storage);
    const location = memoryLocation({ path: '/live', record: true });
    render(<App services={fakeServices({ session })} location={location.hook} fetch={fetch} thisComputer />);
    return { local, session };
  }

  it('opens without a code, and after signing out waits for the button', async () => {
    const fetch = fakeFetch();
    const { local, session } = open(fetch);
    await waitFor(() => expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Live'));
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(fetch.mock.calls[0]?.[1]?.body))).toEqual({ this_computer: true });
    expect(local.items.has(STORAGE_KEY)).toBe(true);

    act(() => session.clear());
    const button = await screen.findByRole('button', { name: 'Open Cardea' });
    expect(fetch).toHaveBeenCalledTimes(1);
    await userEvent.setup().click(button);
    await waitFor(() => expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Live'));
  });

  it('shows the code screen when the server asks for a code', async () => {
    open(vi.fn(async () => Response.json({ code_needed: true })));
    expect(await screen.findByLabelText('Pairing code')).toBeTruthy();
  });
});

describe('UI.34 sign in', () => {
  it('code in body, token in the chosen storage, nothing in the address', async () => {
    for (const remember of [false, true]) {
      const user = userEvent.setup();
      const { session, local, storage } = storages();
      const fetch = fakeFetch();
      const { location } = renderSignedOut(storage, fetch);

      await user.type(screen.getByLabelText('Pairing code'), CODE);
      await user.type(screen.getByLabelText('A name for this browser (optional)'), 'Phone');
      if (remember) await user.click(screen.getByRole('checkbox', { name: /stay signed in on this device/i }));
      await user.click(screen.getByRole('button', { name: 'Sign in' }));
      await waitFor(() => expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Live'));

      // The code went in the JSON body of a POST to the session route, with no cookie.
      expect(fetch).toHaveBeenCalledTimes(1);
      const [url, init] = fetch.mock.calls[0] ?? [];
      expect(url).toBe(SESSION_ROUTE);
      expect(init?.method).toBe('POST');
      expect(init?.credentials).toBe('omit');
      expect(new Headers(init?.headers).get('content-type')).toBe('application/json');
      expect(JSON.parse(String(init?.body))).toEqual({ code: CODE, device: 'Phone', remember });
      expect(String(url)).not.toContain('EFGH');

      // The token is in the chosen storage only.
      const chosen = remember ? local : session;
      const other = remember ? session : local;
      expect(JSON.parse(chosen.items.get(STORAGE_KEY) ?? '{}')).toEqual({ token: TOKEN, id: ID, expires_at: LATER });
      expect(other.items.has(STORAGE_KEY)).toBe(false);

      // Nothing in the address: neither the code nor the token.
      const addresses = [...location.history, window.location.href].join(' ');
      expect(addresses).not.toMatch(/ABCD|EFGH|ui_tok/);
      document.body.innerHTML = '';
    }
  });

  it('S12 sign in from the installed app reports installed: true (display only)', async () => {
    const user = userEvent.setup();
    const original = window.matchMedia;
    window.matchMedia = ((query: string) =>
      ({
        matches: query === '(display-mode: standalone)',
        media: query,
      }) as MediaQueryList) as typeof window.matchMedia;
    try {
      const { storage } = storages();
      const fetch = fakeFetch();
      renderSignedOut(storage, fetch);
      await user.type(screen.getByLabelText('Pairing code'), CODE);
      await user.click(screen.getByRole('button', { name: 'Sign in' }));
      await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
      const [, init] = fetch.mock.calls[0] ?? [];
      expect(JSON.parse(String(init?.body))).toEqual({ code: CODE, remember: false, installed: true });
    } finally {
      window.matchMedia = original;
      document.body.innerHTML = '';
    }
  });

  it('a wrong code shows the server message and stays signed out', async () => {
    const user = userEvent.setup();
    const { session, local, storage } = storages();
    const message =
      'That code did not work: it was used, it ran out, or a newer one replaced it. On the computer Cardea runs on, open Devices and press Add a device for a new one.';
    const fetch = vi.fn(async () => Response.json({ error: { code: 'unauthorized', message } }, { status: 401 }));
    renderSignedOut(storage, fetch);
    await user.type(screen.getByLabelText('Pairing code'), 'WXYZ-2345');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByText(message)).toBeTruthy();
    expect(session.items.size + local.items.size).toBe(0);
  });

  it('sign out revokes', async () => {
    const user = userEvent.setup();
    const { local, storage } = storages();
    local.setItem(STORAGE_KEY, JSON.stringify({ token: TOKEN, id: ID, expires_at: LATER }));
    const browser = createBrowserSession(storage);
    expect(browser.token()).toBe(TOKEN);

    const revoked: unknown[] = [];
    const { client } = createFakeClient({
      ...defaultHandlers(),
      'ui.sessions.revoke': async (input, options) => {
        // The server asks for its exact sentence; the client sends it back.
        expect(await options.confirm?.('Sign out the browser session')).toBe(true);
        revoked.push(input);
        return { revoked: true, id: input.id };
      },
    });
    const services = fakeServices({ client, session: browser });
    const location = memoryLocation({ path: '/live' });
    render(<App services={services} location={location.hook} fetch={fakeFetch()} />);

    await user.click(await screen.findByRole('button', { name: 'Sign out' }));
    await waitFor(() => expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Sign in'));
    expect(revoked).toEqual([{ id: ID }]);
    expect(browser.token()).toBeNull();
    expect(local.items.has(STORAGE_KEY)).toBe(false);
  });
});
