// s51-page-knows-its-company (PANT-4907): the page at `/ui/c/<tag>/` belongs to that company alone. Everything it asks
// goes below the company's path and everything it keeps ends with the tag; the page at `/ui/` is what it was.
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createOperationsClient } from '../../src/api/client';
import { openEventStream } from '../../src/api/events';
import { createPersonClient, type PersonClient } from '../../src/api/person';
import { address, atDoor, companyTag, own, ownName, pageBase, shared } from '../../src/api/place';
import {
  completeHere,
  createBrowserSession,
  createMemorySession,
  exchangePairingCode,
  signInHere,
} from '../../src/api/session';
import { ALERTS_KEEPER, browserKeeper, leaseKeeper, lockKeeper } from '../../src/api/shared-stream';
import { App } from '../../src/app/App';
import { createReachability } from '../../src/app/reachability';
import { chooseTheme } from '../../src/app/theme';
import { AlertSwitch } from '../../src/notify/AlertSwitch';
import { showCallNotification } from '../../src/notify/call-start';
import { notificationState, setToneEnabled } from '../../src/notify/permission';
import { EMPTY, loadFirst, saveFirst } from '../../src/setup/first/state';
import { dictationSocketUrl } from '../../src/talk/dictation';
import { voiceSocketUrl } from '../../src/talk/voice';
import { createFakeClient, defaultHandlers } from '../support/fake-client';
import { fakeServices } from '../support/render';

const A = 'aaaaaaaaaaa1';
const B = 'bbbbbbbbbbb2';
const go = (path: string) => window.history.replaceState(null, '', path);
const stored = () => Object.fromEntries(Object.keys(localStorage).map((name) => [name, localStorage.getItem(name)]));

beforeEach(() => localStorage.clear());
afterEach(() => {
  localStorage.clear();
  document.querySelector('meta[name="cardea-door"]')?.remove();
  go('/');
});

/** Every address the page's clients ask, one of each, in the order they are asked. */
async function everyAddress(): Promise<string[]> {
  const asked: string[] = [];
  const fetch = (async (input: RequestInfo | URL) => {
    asked.push(String(input));
    return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof globalThis.fetch;
  const session = createMemorySession('a-token');
  const quiet = (run: Promise<unknown>) => run.catch(() => undefined);
  const { signal } = new AbortController();

  const client = createOperationsClient({ session, fetch });
  await quiet(client.call('receptionist.list', {}));
  await quiet(client.characterImage('front-desk', 'calm', signal));
  await quiet(client.characterModel('front-desk', signal, true));
  await quiet(client.recording('front-desk', 'call-1', signal));
  await quiet(client.liveCamera('live-1', signal));
  await quiet(client.liveRoom('live-1', signal));
  await quiet(client.liveVoice('live-1', signal));

  // Whatever the person's client can do, also what is added later.
  const person = createPersonClient({ session, fetch });
  for (const name of Object.keys(person) as (keyof PersonClient)[]) {
    const call = person[name] as (...given: unknown[]) => Promise<unknown>;
    await quiet(Promise.resolve().then(() => call('front-desk', {}, {}, {})));
  }

  await quiet(signInHere({}, fetch));
  await quiet(exchangePairingCode({ code: 'ABCD-EFGH', remember: true }, fetch));
  await completeHere('a-token', fetch);
  const reachability = createReachability({ fetch });
  await reachability.check();
  reachability.stop();
  const before = asked.length;
  const stream = openEventStream({ auth: session, fetch, onEvent: () => {}, retryMs: 60_000 });
  await vi.waitFor(() => expect(asked.length).toBeGreaterThan(before));
  stream.close();
  asked.push(voiceSocketUrl(window.location), dictationSocketUrl(window.location));
  return asked;
}

describe('PANT-4907 which company a page belongs to', () => {
  it('reads it from the path alone, and only a whole tag counts', () => {
    expect(companyTag(`/ui/c/${A}`)).toBe(A);
    expect(companyTag(`/ui/c/${A}/settings/setup`)).toBe(A);
    for (const path of [
      '/',
      '/ui',
      '/ui/',
      '/ui/calls',
      `/ui/c/${A}x/`,
      '/ui/c/short/',
      `/c/${A}/`,
      `/ui/x/ui/c/${A}/`,
    ])
      expect(companyTag(path), path).toBeNull();
    expect(pageBase(`/ui/c/${A}/calls`)).toBe(`/ui/c/${A}`);
    expect(pageBase('/ui/calls')).toBe('/ui');
    expect(pageBase('/uix')).toBe('');
    expect(pageBase('/calls')).toBe('');
  });

  it('asks every address below the path of its company', async () => {
    go(`/ui/c/${A}/calls`);
    const asked = await everyAddress();
    expect(asked.length).toBeGreaterThan(40);
    const base = `${window.location.host}/ui/c/${A}`;
    // The sign-in alone is the address's own: it stands for every company there (s51-swap).
    expect(asked.filter((one) => one.startsWith('/door/'))).toEqual(['/door/v1/session', '/door/v1/session']);
    for (const one of asked.filter((one) => !one.startsWith('/door/')))
      expect(
        one.startsWith(`/ui/c/${A}/api/`) || one.startsWith(`ws://${base}/api/`) || one === `/ui/c/${A}/health`,
        one,
      ).toBe(true);
    expect(asked).toContain(`/ui/c/${A}/health`);
    expect(asked).toContain(`ws://${base}/api/v1/ui/voice`);
    expect(asked).toContain(`ws://${base}/api/v1/ui/dictation`);
  });

  it('asks the same addresses as ever at /ui/ and at the root', async () => {
    go(`/ui/c/${A}/calls`);
    const company = await everyAddress();
    go('/ui/calls');
    const install = await everyAddress();
    expect(install).toEqual(
      company.map((one) => one.replace(`/ui/c/${A}`, '').replace('/door/v1/session', '/api/v1/ui/session')),
    );
    expect(install.filter((one) => !/^(\/api\/|\/health$|ws:\/\/[^/]+\/api\/)/.test(one))).toEqual([]);
    go('/calls');
    expect(await everyAddress()).toEqual(install);
    expect(address('/health')).toBe('/health');
  });
});

describe('PANT-4907 what a browser keeps for a company', () => {
  it('keeps two companies apart, also with a receptionist of the same short name', () => {
    go(`/ui/c/${A}/`);
    own.set('cardea-receptionist', 'front-desk');
    own.set('cardea.first-call.front-desk', '1');
    saveFirst({ ...EMPTY, company: 'Example Studio' });
    go(`/ui/c/${B}/`);
    expect(own.get('cardea-receptionist')).toBeNull();
    expect(own.get('cardea.first-call.front-desk')).toBeNull();
    expect(loadFirst()).toEqual(EMPTY);
    own.set('cardea-receptionist', 'other');
    own.remove('cardea.first-call.front-desk');
    go(`/ui/c/${A}/`);
    expect(own.get('cardea-receptionist')).toBe('front-desk');
    expect(own.get('cardea.first-call.front-desk')).toBe('1');
    expect(loadFirst().company).toBe('Example Studio');
    expect(Object.keys(stored()).every((name) => name.endsWith(`@${A}`) || name.endsWith(`@${B}`))).toBe(true);
  });

  it('shares the colours and the tone, which are the person’s', () => {
    go(`/ui/c/${A}/`);
    chooseTheme('dark');
    setToneEnabled(true);
    go(`/ui/c/${B}/`);
    expect(shared.get('cardea.ui.theme')).toBe('dark');
    expect(stored()).toEqual({ 'cardea.ui.theme': 'dark', 'cardea.alert-tone': 'on' });
    chooseTheme('device');
  });

  it('keeps one sign-in for all companies, under a name of its own', () => {
    const record = { token: 'door-token', id: 'dev_0123456789abcdef', expires_at: '2099-01-01T00:00:00.000Z' };
    localStorage.setItem('cardea.ui.session', JSON.stringify({ ...record, token: 'install-token' }));
    go(`/ui/c/${A}/`);
    const storage = { session: sessionStorage, local: localStorage };
    expect(createBrowserSession(storage).token()).toBeNull();
    createBrowserSession(storage).signedIn(record, true);
    go(`/ui/c/${B}/`);
    expect(createBrowserSession(storage).token()).toBe('door-token');
    // The start page of the same address has no company in its path and says so itself.
    go('/ui/');
    expect(createBrowserSession(storage).token()).toBe('install-token');
    const meta = document.createElement('meta');
    meta.name = 'cardea-door';
    meta.content = '1';
    document.head.append(meta);
    expect(atDoor()).toBe(true);
    expect(createBrowserSession(storage).token()).toBe('door-token');
  });

  it('chooses the tab that keeps the alerts within one company', () => {
    const names: string[] = [];
    const locks = {
      request: async (name: string) => void names.push(name),
    } as unknown as LockManager;
    for (const path of [`/ui/c/${A}/`, `/ui/c/${B}/`, '/ui/']) {
      go(path);
      lockKeeper(locks).want(true);
    }
    expect(names).toEqual([`${ALERTS_KEEPER}@${A}`, `${ALERTS_KEEPER}@${B}`, ALERTS_KEEPER]);

    go(`/ui/c/${A}/`);
    const first = leaseKeeper(localStorage, { id: 'one' });
    first.want(true);
    go(`/ui/c/${B}/`);
    const second = leaseKeeper(localStorage, { id: 'two' });
    second.want(true);
    expect([first.isKeeper(), second.isKeeper()]).toEqual([true, true]);
    first.want(false);
    second.want(false);
    expect(browserKeeper()).toBeTruthy();
  });

  it('stores under the names of today at /ui/', () => {
    go('/ui/');
    expect(ownName('cardea-live')).toBe('cardea-live');
    own.set('cardea-receptionist', 'front-desk');
    own.set('cardea.scope', '{}');
    saveFirst(EMPTY);
    expect(Object.keys(stored()).sort()).toEqual(['cardea-first-five', 'cardea-receptionist', 'cardea.scope']);
  });
});

describe('PANT-4907 the page of a company', () => {
  it('opens its live view in a window of that company', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    go(`/ui/c/${A}/devices`);
    render(<App services={fakeServices({ client: createFakeClient(defaultHandlers()).client })} base={pageBase()} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Pop out the live view' }));
    expect(open).toHaveBeenCalledWith(`/ui/c/${A}/live`, `cardea-live@${A}`, expect.any(String));
    open.mockRestore();
  });

  it('offers no notification and says where they come from', () => {
    const made = vi.fn();
    const Notification = Object.assign(made, { permission: 'granted', requestPermission: vi.fn() });
    vi.stubGlobal('Notification', Notification);
    vi.stubGlobal('isSecureContext', true);
    try {
      const notice = { receptionist: 'Ada', slug: 'front-desk', sessionId: 'live-1', onOpen: () => {} };
      go('/ui/');
      expect(notificationState()).toBe('granted');
      expect(showCallNotification(notice)).toBe(true);
      go(`/ui/c/${A}/`);
      expect(notificationState()).toBe('company');
      expect(showCallNotification(notice)).toBe(false);
      expect(made).toHaveBeenCalledTimes(1);
      render(<AlertSwitch />);
      expect(screen.getByText(/Notifications still come from each company's own app\./)).toBeTruthy();
      expect(screen.queryByRole('button')).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
