// S12.02 in the app: while the install does not answer, the offline screen covers the app and names
// the install by its address, as text. It goes when the install answers again, and the screen under
// it is kept as it was (not drawn again), so nothing typed is lost. A call that gets no answer at all asks the install.
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { memoryLocation } from 'wouter/memory-location';
import { createOperationsClient, OperationError } from '../../src/api/client';
import { createMemorySession } from '../../src/api/session';
import { App } from '../../src/app/App';
import { createReachability, PROBE_PATH } from '../../src/app/reachability';
import { fakeServices } from '../support/render';

const HOST = 'cardea.example.test:8752';

/** A window stand-in: its own `online`/`offline` events, `navigator.onLine` and timers the test runs. */
function fakeWindow(onLine = true) {
  const timers: (() => void)[] = [];
  const win = Object.assign(new EventTarget(), {
    navigator: { onLine },
    setTimeout: ((run: () => void) => timers.push(run)) as unknown as Window['setTimeout'],
    clearTimeout: vi.fn(),
  });
  return { win, timers };
}

/** The install: answers the probe, or not. */
function install() {
  let up = true;
  const fetch = vi.fn(async (input: RequestInfo | URL) => {
    expect(String(input)).toBe(PROBE_PATH);
    if (!up) throw new TypeError('Failed to fetch');
    return new Response('{"status":"ok"}');
  });
  return { fetch, set: (next: boolean) => (up = next) };
}

function renderWith(reachability: ReturnType<typeof createReachability>, token: string | null = 'test-token') {
  const services = fakeServices({ session: createMemorySession(token) });
  const location = memoryLocation({ path: '/talk', record: true });
  return render(<App services={services} location={location.hook} reachability={reachability} host={HOST} />);
}

describe('S12.02 offline screen', () => {
  it('covers the app while the install is away and names it', async () => {
    const user = userEvent.setup();
    const { win, timers } = fakeWindow();
    const server = install();
    const reachability = createReachability({ win, fetch: server.fetch as unknown as typeof fetch });
    renderWith(reachability);

    expect(screen.queryByRole('dialog', { name: 'Offline' })).toBeNull();
    // The screen that was open before the network went.
    const main = screen.getByRole('main');

    act(() => {
      win.dispatchEvent(new Event('offline'));
    });
    const dialog = screen.getByRole('dialog', { name: 'Offline' });
    expect(within(dialog).getByRole('heading', { level: 1 }).textContent).toBe('Offline');
    expect(dialog.textContent).toContain(`This Cardea app belongs to the install at ${HOST}.`);
    expect(dialog.textContent).toContain('never kept on this device');
    expect(dialog.querySelector('.offline-host')?.innerHTML).toBe(HOST);
    // Escape does not put it away.
    await user.keyboard('{Escape}');
    expect(screen.getByRole('dialog', { name: 'Offline' })).toBeTruthy();

    // Still away: trying again keeps it, and it tries again by itself.
    server.set(false);
    await user.click(within(dialog).getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(server.fetch).toHaveBeenCalledTimes(1));
    expect(screen.getByRole('dialog', { name: 'Offline' })).toBeTruthy();
    expect(timers.length).toBeGreaterThan(0);

    // Back: the screen goes and the page under it is as it was.
    server.set(true);
    await act(async () => {
      timers.at(-1)?.();
      await reachability.check();
    });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Offline' })).toBeNull());
    // The same elements, not a fresh render: whatever was typed there is still there.
    expect(screen.getByRole('main')).toBe(main);
    reachability.stop();
  });

  it('the sign-in screen gets it too, and the address is text', async () => {
    const user = userEvent.setup();
    const { win } = fakeWindow();
    const server = install();
    const reachability = createReachability({ win, fetch: server.fetch as unknown as typeof fetch });
    const services = fakeServices({ session: createMemorySession(null) });
    const hostile = '<img src=x onerror=alert(1)>';
    render(<App services={services} reachability={reachability} host={hostile} />);

    // A pairing code half typed when the network goes.
    const code = screen.getByLabelText(/pairing code/i) as HTMLInputElement;
    await user.type(code, 'ABCD');
    act(() => {
      win.dispatchEvent(new Event('offline'));
    });
    const dialog = screen.getByRole('dialog', { name: 'Offline' });
    expect(dialog.querySelector('img')).toBeNull();
    expect(dialog.textContent).toContain(`the install at ${hostile}.`);

    await act(async () => {
      win.dispatchEvent(new Event('online'));
      await reachability.check();
    });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Offline' })).toBeNull());
    expect((screen.getByLabelText(/pairing code/i) as HTMLInputElement).value).toBe('ABCD');
    reachability.stop();
  });

  it('a browser that starts offline shows it at once', () => {
    const { win } = fakeWindow(false);
    const probe = vi.fn();
    const reachability = createReachability({ win, fetch: probe as unknown as typeof fetch });
    renderWith(reachability);
    expect(screen.getByRole('dialog', { name: 'Offline' })).toBeTruthy();
    expect(probe).not.toHaveBeenCalled();
    reachability.stop();
  });

  it('a call with no answer asks the install', async () => {
    const onNetworkError = vi.fn();
    const client = createOperationsClient({
      session: createMemorySession('test-token'),
      fetch: vi.fn(async () => {
        throw new TypeError('Failed to fetch');
      }),
      onNetworkError,
    });
    const failed = client.call('receptionist.list', {});
    await expect(failed).rejects.toBeInstanceOf(OperationError);
    await expect(failed).rejects.toMatchObject({ code: 'network' });
    expect(onNetworkError).toHaveBeenCalledTimes(1);

    // An answer, even an error, is the install being there: no check.
    const answered = createOperationsClient({
      session: createMemorySession('test-token'),
      fetch: vi.fn(async () => new Response('{"error":{"code":"internal_error"}}', { status: 500 })),
      onNetworkError,
    });
    await expect(answered.call('receptionist.list', {})).rejects.toMatchObject({ code: 'internal_error' });
    expect(onNetworkError).toHaveBeenCalledTimes(1);
  });
});
