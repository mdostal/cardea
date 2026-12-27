// PANT-3519: the menu at the top names the business once and each receptionist by its own name; a receptionist is
// renamed there and in Settings; another one is added for the same business without asking for it again.
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { WizardNext } from '../../src/api/operations';
import { byOrganisation } from '../../src/app/receptionists';
import { APART_NOTE } from '../../src/app/Switcher';
import { createFakeClient, defaultHandlers, type Handlers } from '../support/fake-client';
import { fakeServices, renderApp } from '../support/render';

interface Known {
  slug: string;
  brand: string;
  usual: string;
  own?: string;
}

const FOUR: Known[] = [
  { slug: 'example', brand: 'Example Dental', usual: 'Ada, front desk' },
  { slug: 'example-screener', brand: 'Example Dental', usual: 'Ada, screener' },
  { slug: 'example-sales', brand: 'Example Dental', usual: 'Grace, sales' },
  { slug: 'example-team', brand: 'Example Dental', usual: 'Grace, for the team' },
];
const OTHER: Known = { slug: 'garden', brand: 'Example Garden', usual: 'Front desk' };

const text = (value: string) => ({ text: value, source: 'operator' as const, truncated: false });

/** An install that keeps names as the server does: the operator's own, else the usual one. */
function install(rows: Known[], more: Handlers = {}) {
  const { client, calls } = createFakeClient({
    ...defaultHandlers(),
    'receptionist.list': () => ({
      kind: 'done',
      data: { receptionists: rows.map(({ slug, own }) => ({ slug, named: own !== undefined })) },
      untrusted: Object.fromEntries(
        rows.flatMap((row, i) => [
          [`receptionists[${i}].brand`, text(row.brand)],
          [`receptionists[${i}].name`, text(row.own ?? row.usual)],
        ]),
      ),
    }),
    'receptionist.rename': ({ slug, name }) => {
      const row = rows.find((one) => one.slug === slug);
      if (row) row.own = name || undefined;
      return { slug, named: name !== '' };
    },
    ...more,
  } as Handlers);
  return { services: fakeServices({ client }), calls };
}

const summary = () => document.querySelector('.who > summary') as HTMLElement;
const menu = () => screen.findByRole('region', { name: 'Receptionists' });
const copies = () => FOUR.map((one) => ({ ...one }));
async function open(user: ReturnType<typeof userEvent.setup>) {
  await waitFor(() => expect(summary()).toBeTruthy());
  await user.click(summary());
  return menu();
}
const picks = (within_: HTMLElement) =>
  [...within_.querySelectorAll('.who-pick')].map((one) => one.lastElementChild?.textContent);

describe('PANT-3519 the menu at the top', () => {
  it('four receptionists of one business: it is written once, and each has its own name', async () => {
    const user = userEvent.setup();
    renderApp({ path: '/devices', width: 1200, services: install(copies()).services });
    const panel = await open(user);
    expect(summary().textContent).toBe('Example Dental Receptionist: Ada, front desk');
    expect(picks(panel)).toEqual(FOUR.map((one) => one.usual));
    expect(document.querySelector('.shell-top')?.textContent?.match(/Example Dental/g)).toHaveLength(1);
    expect(within(panel).getByText(APART_NOTE)).toBeTruthy();

    await user.click(within(panel).getByRole('button', { name: 'Grace, sales' }));
    expect(summary().textContent).toContain('Grace, sales');
    expect(document.querySelector('.who')?.hasAttribute('open')).toBe(false);
    expect(document.activeElement).toBe(summary());
  });

  it('a rename shows at once, and the usual name comes back', async () => {
    const user = userEvent.setup();
    const { services, calls } = install(copies());
    renderApp({ path: '/devices', width: 1200, services });
    const panel = await open(user);
    await user.click(within(panel).getByRole('button', { name: 'Rename Ada, front desk' }));
    const field = await within(panel).findByRole('textbox', { name: 'New name for Ada, front desk' });
    expect(document.activeElement).toBe(field);
    await user.clear(field);
    await user.type(field, 'Reception downstairs{Enter}');
    const again = await within(panel).findByRole('button', { name: 'Rename Reception downstairs' });
    expect(calls).toContainEqual({
      name: 'receptionist.rename',
      input: { slug: 'example', name: 'Reception downstairs' },
    });
    expect(summary().textContent).toContain('Reception downstairs');
    expect(document.activeElement).toBe(again);

    await user.click(again);
    await user.click(await within(panel).findByRole('button', { name: 'Use the usual name' }));
    await within(panel).findByRole('button', { name: 'Rename Ada, front desk' });
    expect(calls).toContainEqual({ name: 'receptionist.rename', input: { slug: 'example', name: '' } });
  });

  it('a refused name says why and keeps what was typed', async () => {
    const user = userEvent.setup();
    const { services } = install(copies(), {
      'receptionist.rename': () => {
        throw new Error('no');
      },
    });
    renderApp({ path: '/devices', services });
    const panel = await open(user);
    await user.click(within(panel).getByRole('button', { name: 'Rename Ada, screener' }));
    const field = await within(panel).findByRole('textbox');
    await user.type(field, ' two{Enter}');
    expect(await within(panel).findByText('Not saved. Try again.')).toBeTruthy();
    expect((field as HTMLInputElement).value).toContain(' two');
  });

  it('a clash the server told apart is shown as given, in the menu and in the menu entry chosen', async () => {
    const user = userEvent.setup();
    const rows = copies().slice(0, 2);
    Object.assign(rows[0] as Known, { own: 'Ada, front desk' });
    Object.assign(rows[1] as Known, { own: 'Ada, screener (example-screener)' });
    renderApp({ path: '/devices', services: install(rows).services });
    const names = picks(await open(user));
    expect(names).toEqual(['Ada, front desk', 'Ada, screener (example-screener)']);
    expect(new Set(names).size).toBe(names.length);
  });

  it('two businesses are grouped by name, each with its own way to add one', async () => {
    const user = userEvent.setup();
    renderApp({ path: '/devices', services: install([...copies(), OTHER]).services });
    const panel = await open(user);
    const dental = within(panel).getByRole('region', { name: 'Example Dental' });
    const garden = within(panel).getByRole('region', { name: 'Example Garden' });
    expect(picks(dental)).toHaveLength(4);
    expect(picks(garden)).toEqual(['Front desk']);
    const add = within(garden).getByRole('link', { name: 'Add another receptionist for Example Garden' });
    expect(add.getAttribute('href')).toBe('/settings/setup/garden');
  });

  it('capitals and spacing do not make another business', () => {
    const row = (slug: string, organisation: string) => ({ slug, name: slug, named: false, organisation });
    const groups = byOrganisation([row('a', 'Example  Dental'), row('b', 'example dental '), row('c', 'Other')]);
    expect(groups.map((group) => [group.name, group.receptionists.length])).toEqual([
      ['Example Dental', 2],
      ['Other', 1],
    ]);
  });

  it('works by keyboard: open, choose, and Escape leaves the form first, then the menu', async () => {
    const user = userEvent.setup();
    renderApp({ path: '/devices', services: install(copies()).services });
    const panel = await open(user);
    await user.tab();
    expect(document.activeElement?.textContent).toContain('Ada, front desk');
    await user.tab();
    await user.keyboard('{Enter}');
    expect(document.activeElement).toBe(await within(panel).findByRole('textbox'));
    await user.keyboard('{Escape}');
    expect(within(panel).queryByRole('textbox')).toBeNull();
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Rename Ada, front desk');
    await user.keyboard('{Escape}');
    expect(document.querySelector('.who')?.hasAttribute('open')).toBe(false);
    expect(document.activeElement).toBe(summary());
  });

  it('tabbing out of the menu closes it', async () => {
    const user = userEvent.setup();
    renderApp({ path: '/devices', width: 1200, services: install(copies()).services });
    await open(user);
    screen.getAllByRole('link', { name: 'Home' })[0]?.focus();
    expect(document.querySelector('.who')?.hasAttribute('open')).toBe(false);
  });

  it('an empty install opened at its bare address still ends on the start page', async () => {
    const { location } = renderApp({ path: '/', services: install([]).services });
    await waitFor(() => expect(location.history.at(-1)).toBe('/start/company'));
  });

  it('one just made is chosen, not the first', async () => {
    const user = userEvent.setup();
    const rows = copies().slice(0, 1);
    renderApp({ path: '/settings/setup', services: install(rows).services });
    await waitFor(() => expect(summary()).toBeTruthy());
    rows.push({ slug: 'new-one', brand: 'Example Dental', usual: 'Alan, sales' });
    await user.click(screen.getByRole('link', { name: 'Home' }));
    expect(picks(await open(user))).toContain('Alan, sales');
  });
});

describe('PANT-3519 the same name elsewhere', () => {
  it('Settings shows it and renames it, and Devices lists by it', async () => {
    const user = userEvent.setup();
    const { services } = install(copies(), {
      'settings.show': () => ({ receptionist: 'example', settings: [], adapters: [], warnings: [] }),
      'ui.sessions.list': () => ({
        sessions: [
          {
            id: 'ses_example',
            device: 'Phone',
            created_at: '2026-01-01T00:00:00Z',
            expires_at: '2026-02-01T00:00:00Z',
            installed: false,
            push: false,
            scopes: ['read'],
            receptionists: ['example', 'example-team'],
          },
        ],
      }),
    } as unknown as Handlers);
    const app = renderApp({ path: '/settings', services });
    const card = await screen.findByRole('region', { name: 'Name' });
    expect(within(card).getByText('Ada, front desk')).toBeTruthy();
    await user.click(within(card).getByRole('button', { name: 'Rename' }));
    const field = within(card).getByRole('textbox');
    await user.clear(field);
    await user.type(field, 'Reception');
    await user.click(within(card).getByRole('button', { name: 'Save' }));
    expect(await within(card).findByText('Reception')).toBeTruthy();
    expect(summary().textContent).toContain('Reception');
    app.unmount();

    renderApp({ path: '/devices', services });
    expect(await screen.findByText('Receptionists: Reception, Grace, for the team')).toBeTruthy();
  });
});

describe('PANT-3519 another receptionist for the same business', () => {
  it('setup starts with the business answered and does not ask for it', async () => {
    const step: WizardNext['next'] = {
      id: 'identity',
      title: 'Who do they answer for?',
      fields: [
        { name: 'brand', label: 'Business or personal name', kind: 'text', required: true },
        { name: 'slug', label: 'Short name', kind: 'text', required: true, suggested: 'example-dental-2' },
      ],
    } as unknown as WizardNext['next'];
    const { services, calls } = install(copies(), {
      'wizard.next': () =>
        ({
          next: step,
          progress: { index: 0, total: 3 },
          steps: [{ id: 'identity', title: 'Who do they answer for?' }],
          problems: [],
          protected_values: [],
          review: [],
        }) as unknown as WizardNext,
    } as Handlers);
    const user = userEvent.setup();
    const { location } = renderApp({ path: '/devices', services });
    const panel = await open(user);
    await user.click(within(panel).getByRole('link', { name: 'Add another receptionist' }));
    expect(location.history.at(-1)).toBe('/settings/setup/example');
    expect(await screen.findByRole('heading', { level: 1, name: 'Add another receptionist' })).toBeTruthy();
    expect(await screen.findByLabelText(/Short name/)).toBeTruthy();
    expect(screen.queryByLabelText(/Business or personal name/)).toBeNull();
    expect(screen.getByText('For Example Dental, the business you already set up.')).toBeTruthy();
    // Answered where the plan asks for it, so the steps before it are asked as in any setup.
    const asked = () => calls.filter((call) => call.name === 'wizard.next').map((call) => call.input);
    expect(asked()).toEqual([{ answers: {} }, { answers: { brand: 'Example Dental' } }]);
    await user.click(screen.getByRole('button', { name: 'Next' }));
    await waitFor(() =>
      expect(asked().at(-1)).toEqual({ answers: { brand: 'Example Dental', slug: 'example-dental-2' } }),
    );
  });
});
