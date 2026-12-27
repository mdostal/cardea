// J3.117: the meeting settings: the plain ones are changed here, the protected ones at the terminal.
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { Route } from 'wouter';
import { Settings } from '../../src/screens/Settings';
import { openEverySetting } from '../support/every-setting';
import { fakeServices } from '../support/render';
import { renderScreen, SLUG } from '../support/screens';
import { clientOver, needsConfirm, ok } from '../support/wizard';

const VALUES: Record<string, string | number | boolean> = {
  'meetings.auto_join': 'trusted_organisers',
  'meetings.trusted_organisers': 'host@example.com',
  'meetings.select': 'attendee',
  'meetings.invite_address': 'desk@example.com',
  'meetings.operator_address': 'none',
  'meetings.joiners': 'channel.meet-browser',
  'meetings.order': 'dial_in, browser, hosted',
  'meetings.record_audio': false,
  'meetings.listen': 'conversation',
  'meetings.dial_in.allowed_countries': 'own',
  'meetings.dial_in.settle_seconds': 8,
  'meetings.sync_minutes': 5,
  'meetings.max_minutes': 60,
  'meetings.max_joins_per_day': 8,
  'meetings.keep_days': 30,
};

/** Each protected key, with what its row tells the operator to type. */
const COMMANDS: Record<string, string[]> = {
  'meetings.auto_join': [`cardea settings set ${SLUG} meetings.auto_join "trusted_organisers|anyone|off"`],
  'meetings.trusted_organisers': [
    `cardea settings set ${SLUG} meetings.trusted_organisers.add "<address>"`,
    `cardea settings set ${SLUG} meetings.trusted_organisers.remove "<address>"`,
  ],
  'meetings.select': [`cardea settings set ${SLUG} meetings.select "attendee|every_event"`],
  'meetings.invite_address': [`cardea settings set ${SLUG} meetings.invite_address "<address>"`],
  'meetings.joiners': [`cardea meetings joiners add ${SLUG} <adapter>`],
  'meetings.order': [`cardea settings set ${SLUG} meetings.order "dial_in,browser,hosted"`],
  'meetings.record_audio': [`cardea settings set ${SLUG} meetings.record_audio "true|false"`],
  'meetings.dial_in.allowed_countries': [
    `cardea settings set ${SLUG} meetings.dial_in.allowed_countries "<country codes>"`,
  ],
  'meetings.max_minutes': [`cardea settings set ${SLUG} meetings.max_minutes "<minutes>"`],
  'meetings.max_joins_per_day': [`cardea settings set ${SLUG} meetings.max_joins_per_day "<number>"`],
};

describe('J3.117 the meeting settings', () => {
  it('protected settings point to the terminal', async () => {
    const user = userEvent.setup();
    const values = { ...VALUES };
    const text = 'Keep past meetings for 7 days.';
    const { client, seen } = clientOver({
      'settings.show': () =>
        ok({
          receptionist: SLUG,
          revision: 1,
          settings: Object.entries(values).map(([setting, value]) => ({ setting, value })),
          adapters: [],
        }),
      'settings.install.show': () => ok({ public_base_url: null }),
      'settings.set': (body) => {
        if (body.key === 'meetings.keep_days' && body.confirm !== text) return needsConfirm(text);
        values[String(body.key)] = Number(body.value);
        return ok({ receptionist: SLUG, setting: body.key, changed: true, revision: 2, next: null });
      },
    });
    const { container } = renderScreen(
      <Route path="/settings/:page?/:capability?">
        <Settings />
      </Route>,
      { services: fakeServices({ client }), path: '/settings/all' },
    );
    const row = (name: string) => container.querySelector(`[data-setting="${name}"]`) as HTMLElement;
    await openEverySetting(container);
    await waitFor(() => expect(row('meetings.auto_join')).toBeTruthy());
    expect(screen.getByText('Open sign-in view')).toBeTruthy();

    for (const name of Object.keys(VALUES)) {
      const commands = [...row(name).querySelectorAll('code')].map((code) => code.textContent);
      expect(commands, name).toEqual(COMMANDS[name] ?? []);
      expect(row(name).dataset.protected, name).toBe(name in COMMANDS ? 'yes' : 'no');
      // A protected one has nothing to press or to type into; a plain one has its Change.
      expect(within(row(name)).queryAllByRole('button').length, name).toBe(name in COMMANDS ? 0 : 1);
      expect(within(row(name)).queryByRole('textbox'), name).toBeNull();
      expect(row(name).querySelector('[data-value]')?.textContent, name).toBe(String(VALUES[name]));
    }

    // A plain one is saved, with a confirmation where the operation asks for one.
    for (const [name, value] of [
      ['meetings.sync_minutes', '10'],
      ['meetings.keep_days', '7'],
    ] as const) {
      await user.click(screen.getByRole('button', { name: `Change ${name}` }));
      const input = screen.getByRole('textbox', { name: `New value for ${name}` });
      await user.clear(input);
      await user.type(input, value);
      await user.click(within(row(name)).getByRole('button', { name: 'Save' }));
      if (name === 'meetings.keep_days') {
        const asked = await screen.findByRole('alertdialog', { name: 'Confirm' });
        expect(within(asked).getByText(text)).toBeTruthy();
        await user.click(within(asked).getByRole('button', { name: 'Confirm' }));
      }
      await waitFor(() => expect(row(name).querySelector('[data-value]')?.textContent).toBe(value));
    }
    const set = seen.filter(({ name }) => name === 'settings.set').map(({ body }) => String(body.key));
    expect(set.filter((key) => key in COMMANDS)).toEqual([]);
  });
});
