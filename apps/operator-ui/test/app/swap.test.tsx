// s51-swap (PANT-4910): the companies of one address in one drop-down, and what happens around a change of company.
// The address is a stand-in that answers `/door/v1/...` as the contract of the epic says; e2e/one-page.e2e.ts does the
// same in a real browser.
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createOperationsClient } from '../../src/api/client';
import { type Company, createDoor, type DoorDevice } from '../../src/api/door';
import { pageBase } from '../../src/api/place';
import { createBrowserSession, createMemorySession } from '../../src/api/session';
import { signOut } from '../../src/api/sign-out';
import { App } from '../../src/app/App';
import { ApproveHere } from '../../src/app/ApproveHere';
import { DOWN_POLL_MS, LAST_KEY, STARTING_POLL_MS } from '../../src/app/companies';
import { held, spokenInto, watchWriting } from '../../src/app/holding';
import { GoogleConnect } from '../../src/screens/GoogleConnect';
import { OWED_POLL_MS } from '../../src/screens/SharedDevices';
import { createFakeClient } from '../support/fake-client';
import { push } from '../support/live';
import { fakeGoogle, fakeServices, renderWithServices } from '../support/render';
import { renderLiveCall, takeover } from '../support/takeover';
import { mockViewport } from '../support/viewport';

const STUDIO = 'k3v9q2m7x1ab';
const GARDEN = 'p8d4w6z0c5ef';
const BAKERY = 't1h7n3s9y2gj';
const ME = 'dev_0123456789abcdef';
const three = (): Company[] => [
  { tag: STUDIO, name: 'Example Studio', state: 'up' },
  { tag: GARDEN, name: 'Example Garden', state: 'up' },
  { tag: BAKERY, name: 'Example Bakery', state: 'up' },
];
const device = (over: Partial<DoorDevice>): DoorDevice => ({
  id: ME,
  label: 'Example laptop',
  created_at: '2026-12-01T10:00:00.000Z',
  last_used_at: '2026-12-31T10:00:00.000Z',
  this_one: false,
  owed: [],
  ...over,
});
const answer = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const go = (path: string) => window.history.replaceState(null, '', path);

/** The address: its companies and devices, what it was asked, and where the page went. */
function place(companies: Company[] = three(), devices: DoorDevice[] = [device({ this_one: true })]) {
  const asked: { path: string; body: Record<string, string> | null; token: string | null }[] = [];
  const left: string[] = [];
  const state = { companies, devices, signedOut: false, owed: [] as string[] };
  const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, string>) : null;
    asked.push({ path, body, token: new Headers(init?.headers).get('authorization') });
    if (state.signedOut) return answer(401, { error: { code: 'door_signed_out', message: 'Sign in again.' } });
    if (path === '/door/v1/companies') return answer(200, { companies: state.companies });
    if (path === '/door/v1/devices') return answer(200, { devices: state.devices });
    if (path === '/door/v1/devices/rename') {
      state.devices = state.devices.map((one) => (one.id === body?.id ? { ...one, label: body.label ?? '' } : one));
      return answer(200, { ok: true });
    }
    if (path === '/door/v1/devices/remove') {
      state.devices = state.devices.flatMap((one) =>
        one.id !== body?.id ? [one] : state.owed.length > 0 ? [{ ...one, owed: state.owed }] : [],
      );
      return answer(200, { ok: true, owed: state.owed });
    }
    return answer(404, { error: { code: 'not_found', message: 'Unknown.' } });
  }) as typeof globalThis.fetch;
  const session = createMemorySession('door-token');
  const door = createDoor({ session, fetch });
  const services = { ...fakeServices({ session, leave: (url) => left.push(url) }), door };
  return { state, asked, left, session, door, services, fetch };
}

function show(at: ReturnType<typeof place>, path = `/ui/c/${STUDIO}/devices`, width = 1200) {
  mockViewport(width);
  go(path);
  return render(<App services={at.services} base={pageBase()} />);
}

const opener = () => document.querySelector('.who-open') as HTMLElement;
async function menu(user: ReturnType<typeof userEvent.setup>) {
  await waitFor(() => expect(opener()?.textContent).toContain('Example Studio'));
  await user.click(opener());
  const dialog = await screen.findByRole('dialog');
  return within(dialog).getByRole('region', { name: 'Companies' });
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
});
afterEach(() => {
  vi.useRealTimers();
  localStorage.clear();
  document.querySelector('meta[name="cardea-door"]')?.remove();
  go('/');
});

describe('PANT-4910 the menu of companies', () => {
  it('shows every name and which one is open; a press opens the same part in the other', async () => {
    const user = userEvent.setup();
    const at = place();
    show(at, `/ui/c/${STUDIO}/settings/setup`);
    const rows = within(await menu(user)).getAllByRole('link');
    expect(rows.map((one) => [one.textContent, one.getAttribute('aria-current')])).toEqual([
      ['EExample StudioOpen now', 'true'],
      ['EExample Garden', null],
      ['EExample Bakery', null],
    ]);
    // A real address, so a new tab works too; the letter in front is not read out.
    expect(rows[1]?.getAttribute('href')).toBe(`/ui/c/${GARDEN}/`);
    expect(screen.getByRole('link', { name: 'Example Garden' })).toBe(rows[1]);
    await user.click(rows[1] as HTMLElement);
    expect(at.left).toEqual([`/ui/c/${GARDEN}/settings/setup`]);
    expect(at.asked.every((one) => one.token === 'Bearer door-token')).toBe(true);
  });

  it('leaves the open record behind: it belongs to one company', async () => {
    const user = userEvent.setup();
    const at = place();
    show(at, `/ui/c/${STUDIO}/calls/call-1`);
    await user.click(within(await menu(user)).getByRole('link', { name: 'Example Garden' }));
    expect(at.left).toEqual([`/ui/c/${GARDEN}/calls`]);
  });

  it('works by keyboard alone, and the open one only closes the list', async () => {
    const user = userEvent.setup();
    const at = place();
    show(at);
    await waitFor(() => expect(opener()?.textContent).toContain('Example Studio'));
    opener().focus();
    await user.keyboard('{Enter}');
    const dialog = await screen.findByRole('dialog');
    const garden = within(dialog).getByRole('link', { name: 'Example Garden' });
    for (let i = 0; i < 12 && document.activeElement !== garden; i++) await user.tab();
    expect(document.activeElement).toBe(garden);
    await user.keyboard('{Enter}');
    expect(at.left).toEqual([`/ui/c/${GARDEN}/devices`]);
    await user.click(within(dialog).getByRole('link', { name: /Example Studio/ }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(at.left).toHaveLength(1);
  });

  it('says beside a company that it does not run, and still opens it', async () => {
    const user = userEvent.setup();
    const at = place();
    at.state.companies = three().map((one, i) => (i === 1 ? { ...one, state: 'down' } : one));
    at.state.companies[2] = { ...(at.state.companies[2] as Company), state: 'starting' };
    show(at);
    const rows = within(await menu(user)).getAllByRole('link');
    expect(rows.map((one) => one.textContent)).toEqual([
      'EExample StudioOpen now',
      'EExample GardenNot running',
      'EExample BakeryStarting again',
    ]);
    await user.click(rows[1] as HTMLElement);
    expect(at.left).toEqual([`/ui/c/${GARDEN}/devices`]);
  });

  it('is not there with one company, nor on the page of an install', async () => {
    const user = userEvent.setup();
    const at = place(three().slice(0, 1));
    const app = show(at);
    await waitFor(() => expect(opener()).toBeTruthy());
    await user.click(opener());
    const dialog = await screen.findByRole('dialog');
    await waitFor(() => expect(at.asked.length).toBeGreaterThan(1));
    expect(within(dialog).queryAllByRole('link', { name: /^Example (Studio|Garden|Bakery)/ })).toEqual([]);
    expect(document.querySelector('[data-company]')).toBeNull();
    app.unmount();

    go('/ui/devices');
    render(<App services={fakeServices()} base={pageBase()} />);
    await waitFor(() => expect(opener()).toBeTruthy());
    await user.click(opener());
    await screen.findByRole('dialog');
    expect(document.querySelector('[data-company]')).toBeNull();
  });

  it('does not ask an install for the other installs of its computer', async () => {
    const user = userEvent.setup();
    const at = place();
    const installs = vi.fn(async () => ({ shown: false as const }));
    at.services.person.installs = installs;
    show(at);
    await menu(user);
    expect(installs).not.toHaveBeenCalled();
  });
});

describe('PANT-4910 what a change would take away', () => {
  it('asks first when words are half written, and Stay keeps them', async () => {
    const user = userEvent.setup();
    const at = place();
    show(at);
    await user.click(await screen.findByRole('button', { name: 'Rename Example laptop' }));
    const box = screen.getByRole('textbox', { name: 'New name for Example laptop' });
    await user.clear(box);
    await user.type(box, 'Half a na');
    const rows = await menu(user);
    await user.click(within(rows).getByRole('link', { name: 'Example Garden' }));
    const ask = within(rows).getByRole('group', { name: 'Change to Example Garden?' });
    expect(ask.textContent).toContain('not sent or saved yet');
    expect(at.left).toEqual([]);
    const stay = within(ask).getByRole('button', { name: 'Stay here' });
    expect(document.activeElement).toBe(stay);
    await user.click(stay);
    expect(document.activeElement).toBe(within(rows).getByRole('link', { name: 'Example Garden' }));
    expect((box as HTMLInputElement).value).toBe('Half a na');

    await user.keyboard('{Enter}');
    await user.click(within(rows).getByRole('button', { name: 'Change' }));
    expect(at.left).toEqual([`/ui/c/${GARDEN}/devices`]);
  });

  it('knows words that were sent, taken back, searched for or spoken', () => {
    const stop = watchWriting();
    document.body.insertAdjacentHTML(
      'beforeend',
      '<form id="f"><textarea></textarea><input type="search"><span></span></form>',
    );
    const form = document.querySelector('#f') as HTMLFormElement;
    const area = form.querySelector('textarea') as HTMLTextAreaElement;
    const search = form.querySelector('input') as HTMLInputElement;
    const type = (box: HTMLTextAreaElement | HTMLInputElement, text: string) => {
      box.focus();
      box.value = text;
      fireEvent.input(box);
    };
    expect(held()).toBeNull();
    type(search, 'a name');
    expect(held()).toBeNull();
    type(area, 'a word');
    expect(held()).toBe('words');
    type(area, '');
    expect(held()).toBeNull();
    type(area, 'a word');
    fireEvent.submit(form);
    expect(held()).toBeNull();
    area.value = 'spoken';
    spokenInto(form.querySelector('span'));
    expect(held()).toBe('words');
    form.remove();
    expect(held()).toBeNull();
    stop();
  });

  it('counts a call this device took over as a talk, and knows its own number in the company', () => {
    go(`/ui/c/${STUDIO}/live`);
    const session = createBrowserSession({ session: sessionStorage, local: localStorage });
    session.signedIn({ token: 'door-token', id: ME, expires_at: '2020-01-01T00:00:00.000Z' }, true);
    const { services, unmount } = renderLiveCall({ session });
    push(services, [takeover('take', 'operator', 'ui_0123456789abcdef')]);
    expect(screen.getByText('You have the conversation')).toBeTruthy();
    expect(held()).toBe('talk');
    push(services, [takeover('release', 'model', 'ui_0123456789abcdef')]);
    expect(held()).toBeNull();
    push(services, [takeover('take', 'operator', 'ui_fedcba9876543210')]);
    expect(screen.getByText('Another device has the conversation')).toBeTruthy();
    unmount();
  });
});

describe('PANT-4910 a company that does not run', () => {
  it('says so on its own page, offers the others, and goes on by itself', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const at = place();
    at.state.companies = three().map((one, i) => (i === 0 ? { ...one, state: 'down' } : one));
    show(at);
    expect(await screen.findByRole('heading', { name: 'Example Studio is not running' })).toBeTruthy();
    expect(opener()).toBeNull();
    const others = screen.getByRole('region', { name: 'Your other companies' });
    expect(
      within(others)
        .getAllByRole('link')
        .map((one) => one.textContent),
    ).toEqual(['EExample Garden', 'EExample Bakery']);
    at.state.companies = three().map((one, i) => (i === 0 ? { ...one, state: 'starting' } : one));
    await act(() => vi.advanceTimersByTimeAsync(DOWN_POLL_MS));
    expect(await screen.findByRole('heading', { name: 'Example Studio is starting again' })).toBeTruthy();
    at.state.companies = three();
    await act(() => vi.advanceTimersByTimeAsync(STARTING_POLL_MS));
    expect(await screen.findByRole('heading', { name: 'Devices' })).toBeTruthy();
    expect(screen.queryByText(/is starting again/)).toBeNull();
  });

  it('covers the page when it stops in use, and keeps what is half written', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const at = place();
    show(at);
    await user.click(await screen.findByRole('button', { name: 'Rename Example laptop' }));
    const box = screen.getByRole('textbox', { name: 'New name for Example laptop' }) as HTMLInputElement;
    await user.type(box, ' two');
    // One of the page's calls to the company is answered by the address in its place.
    const stopped = createDoor({
      session: at.session,
      fetch: (async () => answer(503, { error: { code: 'company_down', message: 'Not running.' } })) as typeof fetch,
    });
    const why: string[] = [];
    stopped.onAway((one) => why.push(one));
    await stopped.fetch('/ui/c/x/api/v1/op');
    expect(why).toEqual(['down']);

    at.state.companies = three().map((one, i) => (i === 0 ? { ...one, state: 'down' } : one));
    await user.click(opener());
    const over = await screen.findByRole('dialog', { name: 'Example Studio is not running' });
    expect(within(over).getByRole('link', { name: 'Example Garden' })).toBeTruthy();
    expect(box.isConnected).toBe(true);
    at.state.companies = three();
    await act(() => vi.advanceTimersByTimeAsync(DOWN_POLL_MS));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: /is not running/ })).toBeNull());
    expect(box.isConnected).toBe(true);
    expect(box.value).toBe('Example laptop two');
  });

  it('says that a company was taken off, or that it removed this device', async () => {
    const at = place();
    const app = show(at, '/ui/c/zzzzzzzzzzzz/home');
    expect(await screen.findByRole('heading', { name: 'This company is not here any more' })).toBeTruthy();
    app.unmount();
  });

  it('never signs the device out because of one company', async () => {
    const session = createMemorySession('door-token');
    const away: string[] = [];
    let next = answer(401, { error: { code: 'unauthorized', message: 'No.' } });
    const door = createDoor({ session, fetch: (async () => next) as typeof fetch });
    door.onAway((why) => away.push(why));
    go(`/ui/c/${STUDIO}/`);
    const client = createOperationsClient({ session, fetch: door.fetch });
    await expect(client.call('receptionist.list', {})).rejects.toMatchObject({ status: 503 });
    expect(session.token()).toBe('door-token');
    next = answer(403, { error: { code: 'company_removed_device', message: 'Removed.' } });
    await expect(client.call('receptionist.list', {})).rejects.toMatchObject({ status: 403 });
    next = answer(404, { error: { code: 'company_unknown', message: 'Gone.' } });
    await expect(client.call('receptionist.list', {})).rejects.toMatchObject({ status: 404 });
    expect(away).toEqual(['down', 'removed', 'unknown']);
    next = answer(401, { error: { code: 'door_signed_out', message: 'Sign in again.' } });
    await expect(client.call('receptionist.list', {})).rejects.toBeTruthy();
    expect(session.token()).toBeNull();
  });
});

describe('PANT-4910 the start, the sign-in and the end of it', () => {
  it('opens the company used last at the address without one, else the first that runs', async () => {
    const meta = Object.assign(document.createElement('meta'), { name: 'cardea-door', content: '1' });
    document.head.append(meta);
    localStorage.setItem(LAST_KEY, BAKERY);
    const last = place();
    show(last, '/ui/').unmount();
    const at = place();
    const app = show(at, '/ui/');
    await waitFor(() => expect(at.left).toEqual([`/ui/c/${BAKERY}/home`]));
    app.unmount();
    localStorage.removeItem(LAST_KEY);
    const first = place(three().map((one, i) => (i === 0 ? { ...one, state: 'down' } : one)));
    const app2 = show(first, '/ui/');
    await waitFor(() => expect(first.left).toEqual([`/ui/c/${GARDEN}/home`]));
    app2.unmount();
    const none = place([]);
    show(none, '/ui/');
    expect(await screen.findByRole('heading', { name: 'No company yet' })).toBeTruthy();
  });

  it('remembers the open company for all of them', async () => {
    show(place());
    await waitFor(() => expect(localStorage.getItem(LAST_KEY)).toBe(STUDIO));
    show(place(), `/ui/c/${GARDEN}/devices`);
    await waitFor(() => expect(localStorage.getItem(LAST_KEY)).toBe(GARDEN));
  });

  it('signs in with one code for all, and out of all', async () => {
    const user = userEvent.setup();
    const at = place();
    at.session.clear();
    const sent: { path: string; body: unknown }[] = [];
    const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      sent.push({ path: String(input), body: JSON.parse(String(init?.body)) });
      return answer(200, { token: 'new-token', id: ME, expires_at: '2020-01-01T00:00:00.000Z' });
    }) as typeof globalThis.fetch;
    go(`/ui/c/${STUDIO}/devices`);
    mockViewport(1200);
    render(<App services={at.services} base={pageBase()} fetch={fetch} />);
    expect(screen.getByText(/One code opens all your companies/)).toBeTruthy();
    await user.type(screen.getByLabelText('Pairing code'), 'WXYZ-2345');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(sent).toEqual([
      { path: '/door/v1/session', body: expect.objectContaining({ code: 'WXYZ-2345', remember: true }) },
    ]);
    await waitFor(() => expect(opener()).toBeTruthy());

    const session = createBrowserSession({ session: sessionStorage, local: localStorage });
    session.signedIn({ token: 'door-token', id: ME, expires_at: '2020-01-01T00:00:00.000Z' }, true);
    // The address makes a sign-in last longer with each use and does not say so: a passed date ends nothing here.
    expect(createBrowserSession({ session: sessionStorage, local: localStorage }).token()).toBe('door-token');
    const { client, calls } = createFakeClient();
    expect(await signOut(client, session, createDoor({ session, fetch: at.fetch }))).toEqual({ revoked: true });
    expect(at.asked.at(-1)).toMatchObject({ path: '/door/v1/devices/remove', body: { id: ME } });
    expect(calls).toEqual([]);
    expect(session.token()).toBeNull();
  });

  it('asks before signing out when words are half written, and Stay keeps them', async () => {
    const user = userEvent.setup();
    const at = place();
    show(at);
    await user.click(await screen.findByRole('button', { name: 'Rename Example laptop' }));
    const box = screen.getByRole('textbox', { name: 'New name for Example laptop' });
    await user.clear(box);
    await user.type(box, 'Unsaved edit');

    await user.click(screen.getByText('Menu'));
    await user.click(screen.getByRole('button', { name: 'Sign out of all companies' }));
    const prompt = screen.getByRole('group', { name: 'Sign out of all companies?' });
    expect(prompt.textContent).toContain('not sent or saved yet');
    expect(at.session.token()).toBe('door-token');

    await user.click(within(prompt).getByRole('button', { name: 'Stay here' }));
    expect(screen.queryByRole('group', { name: 'Sign out of all companies?' })).toBeNull();
    expect(at.session.token()).toBe('door-token');
    expect((box as HTMLInputElement).value).toBe('Unsaved edit');

    await user.click(screen.getByRole('button', { name: 'Sign out of all companies' }));
    const again = screen.getByRole('group', { name: 'Sign out of all companies?' });
    await user.click(within(again).getByRole('button', { name: 'Sign out of all companies' }));
    await waitFor(() => expect(at.session.token()).toBeNull());
  });
});

describe('PANT-4910 Devices of the address', () => {
  const PHONE = device({ id: 'dev_fedcba9876543210', label: 'Example phone' });

  it('removes a device everywhere with one press, and says who hears of it later', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const at = place(three(), [device({ this_one: true }), PHONE]);
    at.state.owed = ['Example Bakery'];
    show(at);
    const row = await screen.findByRole('listitem', { name: 'Example phone' });
    await user.click(within(row).getByRole('button', { name: 'Remove Example phone' }));
    expect(within(row).getByText(/from every company\?/)).toBeTruthy();
    await user.click(within(row).getByRole('button', { name: 'Confirm' }));
    expect(await screen.findByText(/Example phone is removed\. Example Bakery is not running/)).toBeTruthy();
    expect(at.asked.filter((one) => one.path.endsWith('/remove')).map((one) => one.body)).toEqual([{ id: PHONE.id }]);
    expect(screen.queryByRole('button', { name: 'Remove Example phone' })).toBeNull();
    // Told: the row goes by itself.
    at.state.devices = at.state.devices.filter((one) => one.this_one);
    await act(() => vi.advanceTimersByTimeAsync(OWED_POLL_MS));
    await waitFor(() => expect(screen.queryByRole('listitem', { name: 'Example phone' })).toBeNull());
  });

  it('renames one, and says where notifications and links open', async () => {
    const user = userEvent.setup();
    const at = place(three(), [device({ this_one: true }), PHONE]);
    show(at);
    await user.click(await screen.findByRole('button', { name: 'Rename Example phone' }));
    const box = screen.getByRole('textbox', { name: 'New name for Example phone' });
    await user.clear(box);
    await user.type(box, 'My phone{Enter}');
    expect(await screen.findByRole('listitem', { name: 'My phone' })).toBeTruthy();
    expect(
      screen.getByText(
        "Notifications still come from each company's own app. Links in messages also open that company's own page.",
      ),
    ).toBeTruthy();
    const words = document.querySelector('#main')?.textContent ?? '';
    expect(words.replace(/cardea door code/g, '')).not.toMatch(/\b(door|install|tag)\b/i);
  });
});

describe('PANT-4910 Google, which cannot come back here', () => {
  const ELSEWHERE = "Google is connected on this company's own page, not on the page for all companies.";

  it('says so in place of Approve', async () => {
    renderWithServices(
      <ApproveHere id="approval-1" />,
      fakeServices({
        person: {
          look: async () => ({
            summary: 'Read the calendar.',
            details: [],
            terminal_only: false,
            keys: [],
            google_consent: {
              redirect_uri: null,
              ready: false,
              register: ELSEWHERE,
              terminal: 'x',
              purpose: 'Approving sends you to Google.',
              not_here: true,
            },
          }),
        },
      }),
    );
    expect(await screen.findByText(ELSEWHERE)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Approve/ })).toBeNull();
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.getByRole('button', { name: 'Turn it down' })).toBeTruthy();
  });

  it('says so on the calendar page before anything is typed', async () => {
    go(`/ui/c/${STUDIO}/`);
    renderWithServices(
      <GoogleConnect slug="front-desk" onDone={() => {}} onQuick={() => {}} />,
      fakeServices({
        person: { google: async () => fakeGoogle({ redirect_uri: null, ready: false, register: ELSEWHERE }) },
      }),
    );
    expect(await screen.findByText(ELSEWHERE)).toBeTruthy();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Connect Google' })).toBeNull();
  });

  it('at the shared address hides Meet consent buttons while keeping Stop reading transcripts', async () => {
    go(`/ui/c/${STUDIO}/`);
    renderWithServices(
      <GoogleConnect slug="studio" onDone={() => {}} onQuick={() => {}} />,
      fakeServices({
        person: {
          google: async () =>
            fakeGoogle({
              client: true,
              granted: true,
              may_change: true,
              redirect_uri: null,
              ready: false,
              register: ELSEWHERE,
              receptionists: [
                { slug: 'studio', reading: true, booking: true, transcripts: true, transcripts_in_order: true },
              ],
              transcripts: { read: true, auto: false, steps: [] },
            }),
        },
      }),
    );
    expect(await screen.findByRole('button', { name: 'Stop reading transcripts' })).toBeTruthy();
    expect(
      screen.queryByRole('button', { name: /Give the right again|Let Cardea read meeting transcripts/ }),
    ).toBeNull();
    expect(screen.queryByRole('button', { name: /write them by itself/ })).toBeNull();
  });

  it('shows the usual sentence instead of Approve when a waiting change is refused at the shared address', async () => {
    const USUAL = "Open this company's own page on the computer Cardea runs on for this.";
    renderWithServices(
      <ApproveHere id="approval-2" />,
      fakeServices({
        person: {
          look: async () => ({
            summary: 'Set operator address.',
            details: [],
            terminal_only: false,
            keys: [],
            not_here: USUAL,
          }),
        },
      }),
    );
    expect(await screen.findByText(USUAL)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Approve/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'Turn it down' })).toBeTruthy();
  });
});

describe('too_large (413) from the shared address', () => {
  it('passes through the door client without marking the company away, and surfaces a plain message', async () => {
    const { createOperationsClient, OperationError } = await import('../../src/api/client');
    const { createPersonClient } = await import('../../src/api/person');
    const { refusal } = await import('../../src/meetings/text');
    const session = createMemorySession('tok_413');
    const away: string[] = [];
    const door = createDoor({
      session,
      fetch: async () =>
        new Response(
          JSON.stringify({
            error: { code: 'too_large', message: 'The company did not take all of this. It may be too large.' },
          }),
          { status: 413, headers: { 'content-type': 'application/json' } },
        ),
    });
    door.onAway((why) => away.push(why));
    const client = createOperationsClient({ session, fetch: door.fetch });
    let caught: unknown;
    try {
      await client.call('meetings.chat.import', {
        slug: 'studio',
        chat: { name: 'chat.txt', text: 'x' },
        dry_run: true,
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(OperationError);
    expect((caught as InstanceType<typeof OperationError>).code).toBe('too_large');
    expect((caught as InstanceType<typeof OperationError>).status).toBe(413);
    expect((caught as InstanceType<typeof OperationError>).message).toContain('too large');
    expect(refusal(caught)).toContain('too large');
    expect(away).toEqual([]);
    expect(session.token()).toBe('tok_413');

    // Bare 413 without JSON body is still classified as too_large.
    const bareClient = createOperationsClient({
      session,
      fetch: async () => new Response('', { status: 413 }),
    });
    await expect(bareClient.call('receptionist.list', {})).rejects.toMatchObject({ code: 'too_large', status: 413 });
    const barePerson = createPersonClient({
      session,
      fetch: async () => new Response('', { status: 413 }),
    });
    await expect(barePerson.look('approval_0123456789abcdef')).rejects.toMatchObject({
      code: 'too_large',
      status: 413,
    });
  });
});

describe('reachability probe at the shared address', () => {
  it('sends the bearer token on /ui/c/<tag>/health when signed in, and probes /health when signed out', async () => {
    const { createReachability } = await import('../../src/app/reachability');
    const seen: { url: string; auth: string | undefined }[] = [];
    const fetchStub = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      seen.push({ url: String(input), auth: headers.get('authorization') ?? undefined });
      return new Response('{"status":"ok"}', { status: 200 });
    }) as typeof fetch;

    go(`/ui/c/${STUDIO}/home`);
    const session = createMemorySession('tok_health');
    const signedIn = createReachability({ fetch: fetchStub, session });
    await signedIn.check();
    signedIn.stop();

    const signedOut = createReachability({ fetch: fetchStub, session: createMemorySession(null) });
    await signedOut.check();
    signedOut.stop();

    expect(seen).toEqual([
      { url: `/ui/c/${STUDIO}/health`, auth: 'Bearer tok_health' },
      { url: '/health', auth: undefined },
    ]);
  });

  it('does not show "Nobody by that name." in the company menu while receptionists have not loaded yet', async () => {
    const user = userEvent.setup();
    const at = place();
    const inner = at.services.client;
    at.services.client = {
      ...inner,
      call: ((name: string, input: unknown, opts?: unknown) =>
        name === 'receptionist.list'
          ? new Promise(() => {})
          : inner.call(name as never, input as never, opts as never)) as typeof inner.call,
    };
    show(at);
    await menu(user);
    expect(screen.queryByText('Nobody by that name.')).toBeNull();
  });
});
