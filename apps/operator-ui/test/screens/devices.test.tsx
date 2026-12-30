import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { UiSessionSummary } from '../../src/api/operations';
import { Devices } from '../../src/screens/Devices';
import { createFakeClient } from '../support/fake-client';
import { fakeServices } from '../support/render';
import { renderScreen } from '../support/screens';

const row = (id: string, device: string, installed = false, push = false): UiSessionSummary => ({
  id,
  device,
  receptionists: ['studio'],
  scopes: ['read', 'read_sensitive', 'write'],
  installed,
  push,
  created_at: '2026-12-01T09:00:00.000Z',
  expires_at: '2026-12-31T09:00:00.000Z',
});

describe('devices screen', () => {
  it('lists the signed-in browsers and revokes one after the exact confirmation', async () => {
    const user = userEvent.setup();
    let sessions = [row('ui_00000000000000aa', 'Phone', true, true), row('ui_00000000000000bb', 'Laptop')];
    const sentence = (id: string) =>
      `Sign out the browser session ${id}; it stops working on its next request and its push subscription is deleted. Google Meet panels it approved close too.`;
    const { client, calls } = createFakeClient({
      'ui.sessions.list': () => ({ sessions }),
      'ui.sessions.revoke': async (input, options) => {
        if (input.confirm !== sentence(input.id) && !(await options.confirm?.(sentence(input.id)))) {
          throw new Error('not confirmed');
        }
        sessions = sessions.filter((s) => s.id !== input.id);
        return { revoked: true, id: input.id };
      },
    });
    renderScreen(<Devices />, { services: fakeServices({ client }), path: '/devices' });

    const phone = await screen.findByRole('listitem', { name: 'Phone' });
    expect(phone.textContent).toContain('Installed app · Notifications on');
    expect(screen.getByRole('listitem', { name: 'Laptop' }).textContent).toContain('Browser tab · No notifications');
    await user.click(within(phone).getByRole('button', { name: 'Sign out' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog.textContent).toContain(sentence('ui_00000000000000aa'));
    await user.click(within(dialog).getByRole('button', { name: 'Confirm' }));

    await waitFor(() => expect(screen.queryByRole('listitem', { name: 'Phone' })).toBeNull());
    expect(calls.filter((c) => c.name === 'ui.sessions.revoke').map((c) => c.input)).toEqual([
      { id: 'ui_00000000000000aa' },
    ]);
  });
});
