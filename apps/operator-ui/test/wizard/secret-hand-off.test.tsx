import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { KEY_NEXT, POLL_MS, SECRET_NOTE, SecretHandOff } from '../../src/wizard/SecretHandOff';
import { Wizard } from '../../src/wizard/Wizard';
import { createFakeClient } from '../support/fake-client';
import { fakeServices } from '../support/render';
import { renderScreen } from '../support/screens';
import { COMMAND, fakePlan } from '../support/wizard';

afterEach(() => {
  vi.useRealTimers();
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
});

async function toConnect(user: ReturnType<typeof userEvent.setup>) {
  await user.type(await screen.findByRole('textbox', { name: /Short name/ }), 'front-desk');
  await user.click(screen.getByRole('button', { name: 'Next' }));
  return screen.findByRole('region', { name: 'Access value: not typed here' });
}

describe('UI.77 secret hand-off', () => {
  it('says the page after setup takes a new receptionist’s key, and names no terminal', () => {
    const field = { name: 'numbers.plivo.AUTH_ID', label: 'Plivo Auth ID', kind: 'secret', required: true } as const;
    const held = { field: field.name, present: false, after_apply: true, command: COMMAND };
    const { container } = render(<SecretHandOff field={field} held={held} refresh={() => undefined} />);
    expect(container.textContent).toBe(`Plivo Auth ID${KEY_NEXT}`);
  });

  it('secrets go to the terminal', async () => {
    // Only the poll's interval is faked; promises and the test's own waits run as usual.
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const user = userEvent.setup();
    let held = false;
    const { client, calls } = createFakeClient({ 'wizard.next': fakePlan(() => held) });
    renderScreen(<Wizard />, { services: fakeServices({ client }) });

    const box = await toConnect(user);
    // No input for the value: the note and the exact command instead.
    expect(within(box).queryAllByRole('textbox')).toHaveLength(0);
    expect(box.querySelectorAll('input, textarea, [contenteditable]')).toHaveLength(0);
    expect(box.textContent).toContain(SECRET_NOTE);
    expect(SECRET_NOTE).toBe('No page in setup takes this secret yet; a browser never shows one');
    expect(box.querySelector('details.at-a-terminal')?.hasAttribute('open')).toBe(false);
    expect(box.querySelector('details code')?.textContent).toBe(COMMAND);
    expect(within(box).getByText(/Not set yet/)).toBeTruthy();
    // The ordinary field of the same step is still an input.
    expect(screen.getByRole('textbox', { name: /Account name/ })).toBeTruthy();
    // A required value that is not held yet keeps the step from going on.
    expect((screen.getByRole('button', { name: 'Next' }) as HTMLButtonElement).disabled).toBe(true);

    // Hidden page: no poll.
    const asked = () => calls.filter((call) => call.name === 'wizard.next').length;
    const before = asked();
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    await act(async () => {
      vi.advanceTimersByTime(POLL_MS * 2);
    });
    expect(asked()).toBe(before);

    // Visible again, the value is set at the terminal: the next poll shows the tick.
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    held = true;
    await act(async () => {
      vi.advanceTimersByTime(POLL_MS - 1);
    });
    expect(asked()).toBe(before);
    await act(async () => {
      vi.advanceTimersByTime(1);
    });
    expect(asked()).toBe(before + 1);
    expect(await within(box).findByText('Set')).toBeTruthy();
    await waitFor(() =>
      expect((screen.getByRole('button', { name: 'Next' }) as HTMLButtonElement).disabled).toBe(false),
    );
    // No value was ever sent: the answers carry no field for it.
    for (const call of calls.filter((c) => c.name === 'wizard.next'))
      expect(Object.keys((call.input as { answers: object }).answers)).not.toContain('access');

    // Once held, polling stops.
    await act(async () => {
      vi.advanceTimersByTime(POLL_MS * 3);
    });
    expect(asked()).toBe(before + 1);
  });

  it('drafts are not stored', async () => {
    const user = userEvent.setup();
    localStorage.clear();
    sessionStorage.clear();
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    const { client } = createFakeClient({ 'wizard.next': fakePlan() });
    const { location } = renderScreen(<Wizard />, { services: fakeServices({ client }), path: '/settings/setup' });

    await toConnect(user);
    await user.clear(screen.getByRole('textbox', { name: /Account name/ }));
    await user.type(screen.getByRole('textbox', { name: /Account name/ }), 'draft-account');

    expect(setItem).not.toHaveBeenCalled();
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
    expect(document.cookie).not.toContain('front-desk');
    expect(location.history.every((path) => path === '/settings/setup')).toBe(true);
    setItem.mockRestore();
  });
});
