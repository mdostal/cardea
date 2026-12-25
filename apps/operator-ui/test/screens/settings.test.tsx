import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { Route } from 'wouter';
import { DEVICES_PATH, reconfigurePath, SETUP_PATH, Settings } from '../../src/screens/Settings';
import { isProtected, PROTECTED_NOTE } from '../../src/settings/protected';
import { WAITING } from '../../src/wizard/Review';
import { openEverySetting } from '../support/every-setting';
import { fakeServices } from '../support/render';
import { renderScreen, SLUG } from '../support/screens';
import { clientOver, fakePlan, needsConfirm, ok, pending } from '../support/wizard';

const CONFIRM_TEXT = 'change brand of front-desk';

describe('UI.79 settings', () => {
  it('ordinary edit applies; protected change waits for approval', async () => {
    const user = userEvent.setup();
    const values: Record<string, string> = { brand: 'Front Desk', level: 'screening', 'recording.default': 'off' };
    let asked = false;
    const { client, seen } = clientOver({
      'settings.show': () =>
        ok({
          receptionist: SLUG,
          revision: 3,
          knowledge_entries: [{ id: 'delivery', level: 'dispatch' }],
          settings: Object.entries(values).map(([setting, value]) => ({ setting, value })),
          adapters: [{ capability: 'cap-one', adapter: 'cap-one.sample', settings: '{}' }],
        }),
      'settings.install.show': () => ok({ public_base_url: 'https://cardea.example.com' }),
      'settings.set': (body) => {
        if (isProtected(String(body.key))) return pending('ap-0002');
        if (!asked) {
          asked = true;
          return needsConfirm(CONFIRM_TEXT);
        }
        values[String(body.key)] = String(body.value);
        return ok({ receptionist: SLUG, setting: body.key, changed: true, revision: 4, next: null });
      },
      'wizard.next': (body) => ok(fakePlan()(body as never)),
    });
    const { container, location } = renderScreen(
      <Route path="/settings/:page?/:capability?">
        <Settings />
      </Route>,
      { services: fakeServices({ client }), path: '/settings' },
    );

    const row = (name: string) => container.querySelector(`[data-setting="${name}"]`) as HTMLElement;
    const shown = (name: string) => row(name).querySelector('[data-value]')?.textContent;
    // The dozens of rows are drawn only once the list is opened (PANT-3425).
    await waitFor(() => expect(container.querySelector('.every-setting')).toBeTruthy());
    expect(row('brand')).toBeNull();
    await openEverySetting(container);
    await waitFor(() => expect(row('brand')).toBeTruthy());
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Settings');
    expect(screen.getByText('delivery').parentElement?.textContent).toContain('dispatch');
    expect(isProtected('knowledge.levels')).toBe(true);
    // Groups from `settings.show`.
    expect([...container.querySelectorAll('[data-group]')].map((group) => group.getAttribute('data-group'))).toEqual([
      'receptionist',
      'recording',
      'adapters',
      'install',
    ]);
    // The lock and its note on protected settings only.
    expect(row('brand').dataset.protected).toBe('no');
    expect(row('level').dataset.protected).toBe('yes');
    expect(row('recording.default').dataset.protected).toBe('yes');
    expect(row('level').textContent).toContain(PROTECTED_NOTE);
    expect(PROTECTED_NOTE).toBe('takes effect only after you approve it');
    expect(row('brand').textContent).not.toContain(PROTECTED_NOTE);
    expect(row('public_base_url').dataset.protected).toBe('yes');

    // An ordinary edit: confirmed with the exact text, saved through `settings.set`, and shown.
    await user.click(screen.getByRole('button', { name: 'Change brand' }));
    const input = screen.getByRole('textbox', { name: 'New value for brand' });
    await user.clear(input);
    await user.type(input, 'Front Desk Two');
    await user.click(within(row('brand')).getByRole('button', { name: 'Save' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Confirm' });
    expect(within(dialog).getByText(CONFIRM_TEXT)).toBeTruthy();
    await user.click(within(dialog).getByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(shown('brand')).toBe('Front Desk Two'));
    const sets = seen.filter((request) => request.name === 'settings.set');
    expect(sets.map((request) => request.body)).toEqual([
      { slug: SLUG, key: 'brand', value: 'Front Desk Two' },
      { slug: SLUG, key: 'brand', value: 'Front Desk Two', confirm: CONFIRM_TEXT },
    ]);
    expect(within(row('brand')).getByText('Saved')).toBeTruthy();

    // A protected change: a pending approval, and the value shown stays the one in force.
    await user.click(screen.getByRole('button', { name: 'Change level' }));
    const level = screen.getByRole('textbox', { name: 'New value for level' });
    await user.clear(level);
    await user.type(level, 'responding');
    await user.click(within(row('level')).getByRole('button', { name: 'Ask for approval' }));
    expect((await within(row('level')).findByText(new RegExp(WAITING))).textContent).toBe(
      `${WAITING}. Nothing changed yet.`,
    );
    expect(row('level').querySelector('[data-approval]')?.getAttribute('data-approval')).toBe('ap-0002');
    expect(await within(row('level')).findByRole('button', { name: 'Approve' })).toBeTruthy();
    expect(shown('level')).toBe('screening');
    expect(seen.filter((request) => request.name === 'settings.set').at(-1)?.body).toEqual({
      slug: SLUG,
      key: 'level',
      value: 'responding',
    });

    // Links: set up another, Devices, and Reconfigure for one capability opens the wizard for it.
    expect(screen.getByRole('link', { name: 'Devices' }).getAttribute('href')).toBe(DEVICES_PATH);
    expect(screen.getByRole('link', { name: 'Set up another receptionist' }).getAttribute('href')).toBe(SETUP_PATH);
    await user.click(screen.getByRole('link', { name: 'Reconfigure cap-one' }));
    expect(location.history.at(-1)).toBe(reconfigurePath('cap-one'));
    expect(await screen.findByRole('heading', { level: 1, name: 'Reconfigure cap-one' })).toBeTruthy();
    await waitFor(() => expect(seen.at(-1)?.name).toBe('wizard.next'));
    expect(seen.at(-1)?.body).toEqual({ answers: {}, slug: SLUG, capability: 'cap-one' });
  });
});

// PANT-3416, D113: how it books, in plain words; switching is a pending approval a signed-in person approves here.
describe('PANT-3416 booking choice', () => {
  it('offers Ask me first (default) or Book it straight away and sets booking.mode after approval here', async () => {
    const user = userEvent.setup();
    const values: Record<string, string> = { 'booking.mode': 'hold' };
    const approvals: string[] = [];
    const { client, seen } = clientOver({
      'settings.show': () =>
        ok({
          receptionist: SLUG,
          revision: 3,
          settings: Object.entries(values).map(([setting, value]) => ({ setting, value })),
          adapters: [],
        }),
      'settings.install.show': () => ok({}),
      'settings.set': () => pending('ap-booking-1'),
    });
    const { container } = renderScreen(
      <Route path="/settings/:page?/:capability?">
        <Settings />
      </Route>,
      {
        services: fakeServices({
          client,
          person: {
            approve: async (id) => {
              approvals.push(id);
              values['booking.mode'] = 'book';
              return { data: {}, untrusted: {} };
            },
          },
        }),
        path: '/settings',
      },
    );
    const group = await waitFor(() => {
      const el = container.querySelector<HTMLElement>('[data-group="booking-mode"]');
      if (!el) throw new Error('waiting for the booking choice');
      return el;
    });
    expect(group.textContent).toContain('Now: Ask me first.');
    expect(within(group).getByRole('radio', { name: /Ask me first/ })).toHaveProperty('checked', true);
    await user.click(within(group).getByRole('radio', { name: /Book it straight away/ }));
    await user.click(within(group).getByRole('button', { name: 'Ask for approval' }));
    expect(await within(group).findByText(`${WAITING}. Nothing changed yet.`)).toBeTruthy();
    expect(seen.filter((r) => r.name === 'settings.set').map((r) => r.body)).toEqual([
      { slug: SLUG, key: 'booking.mode', value: 'book' },
    ]);
    // Nothing changed until a signed-in person approves it on this page.
    expect(group.textContent).toContain('Now: Ask me first.');
    await user.click(await within(group).findByRole('button', { name: 'Approve' }));
    expect(approvals).toEqual(['ap-booking-1']);
    await waitFor(() =>
      expect(container.querySelector('[data-group="booking-mode"]')?.textContent).toContain(
        'Now: Book it straight away.',
      ),
    );
  });
});
