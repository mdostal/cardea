// s29-org-menu (PANT-3663, D140): on the computer Cardea runs on, the menu at the top shows this Cardea's receptionists
// "In this Cardea" and the other Cardeas of this computer under "Separate Cardeas", each a plain link to its own page.
// "Add an organisation" makes an empty one and opens its setup. Where the server shows nothing, nothing is shown.
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { OperationError } from '../../src/api/client';
import type { Installs, NewOrganisation, PersonClient } from '../../src/api/person';
import { fakeServices, renderApp } from '../support/render';

const SHOWN: Installs = {
  shown: true,
  here: { name: 'Example Dental', address: 'http://127.0.0.1:8752/' },
  others: [
    { name: 'Example Garden', address: 'http://127.0.0.1:8762/' },
    { name: 'Example Bakery', address: 'http://127.0.0.1:8772/' },
  ],
  can_add: true,
};

function services(person: Partial<PersonClient>, left: string[] = []) {
  return fakeServices({ person, leave: (url) => left.push(url) });
}

const summary = () => document.querySelector('.who > summary') as HTMLElement;
async function open(user: ReturnType<typeof userEvent.setup>) {
  await waitFor(() => expect(summary()).toBeTruthy());
  await user.click(summary());
  return screen.findByRole('region', { name: 'Receptionists' });
}

describe('PANT-3663 the Cardeas of this computer in the menu', () => {
  it('shows this Cardea and the separate ones, each a plain link to its own page', async () => {
    const user = userEvent.setup();
    renderApp({ path: '/devices', width: 1200, services: services({ installs: async () => SHOWN }) });
    const panel = await open(user);
    expect(await within(panel).findByRole('heading', { level: 2, name: 'In this Cardea' })).toBeTruthy();
    const apart = within(panel).getByRole('region', { name: 'Separate Cardeas' });
    const links = within(apart).getAllByRole('link');
    expect(links.map((one) => [one.textContent, one.getAttribute('href')])).toEqual([
      ['Example Garden', 'http://127.0.0.1:8762/'],
      ['Example Bakery', 'http://127.0.0.1:8772/'],
    ]);
    // A plain link: the browser goes there itself, and that Cardea signs this computer in.
    expect(links[0]?.getAttribute('target')).toBeNull();
    expect(within(apart).getByRole('button', { name: 'Add an organisation' })).toBeTruthy();
  });

  it('shows nothing of the others where the server shows nothing, or cannot be asked', async () => {
    for (const installs of [
      async (): Promise<Installs> => ({ shown: false }),
      async (): Promise<Installs> => {
        throw new OperationError('network', 'Cardea could not be reached. Try again.', 0);
      },
    ]) {
      const user = userEvent.setup();
      const app = renderApp({ path: '/devices', width: 1200, services: services({ installs }) });
      const panel = await open(user);
      await waitFor(() => expect(within(panel).getAllByRole('button').length).toBeGreaterThan(0));
      expect(within(panel).queryByText('In this Cardea')).toBeNull();
      expect(within(panel).queryByRole('region', { name: 'Separate Cardeas' })).toBeNull();
      expect(within(panel).queryByText('Add an organisation')).toBeNull();
      app.unmount();
    }
  });

  it('adds an organisation and opens its setup', async () => {
    const user = userEvent.setup();
    const asked: string[] = [];
    const left: string[] = [];
    const made: NewOrganisation = {
      state: 'ready',
      name: 'Example Garden',
      address: 'http://127.0.0.1:8762/',
      page: 'http://127.0.0.1:8762/ui/start',
    };
    const person = {
      installs: async (): Promise<Installs> => ({ ...SHOWN, others: [] }),
      addOrganisation: async (name: string) => {
        asked.push(name);
        return made;
      },
    };
    renderApp({ path: '/devices', width: 1200, services: services(person, left) });
    const panel = await open(user);
    const apart = await within(panel).findByRole('region', { name: 'Separate Cardeas' });
    expect(within(apart).getByText('None yet. Each one shares nothing with this one.')).toBeTruthy();
    await user.click(within(apart).getByRole('button', { name: 'Add an organisation' }));
    const field = within(apart).getByRole('textbox', { name: 'Name of the organisation' });
    expect(document.activeElement).toBe(field);
    await user.type(field, '  Example Garden {Enter}');
    await waitFor(() => expect(left).toEqual(['http://127.0.0.1:8762/ui/start']));
    expect(asked).toEqual(['Example Garden']);
    expect(within(apart).getByRole('link', { name: 'Open the setup of Example Garden' }).getAttribute('href')).toBe(
      'http://127.0.0.1:8762/ui/start',
    );
  });

  it('gives the command where this computer does not start it, and says why when it fails', async () => {
    const user = userEvent.setup();
    const left: string[] = [];
    let fail = true;
    const person = {
      installs: async () => SHOWN,
      addOrganisation: async (name: string): Promise<NewOrganisation> => {
        if (fail) throw new OperationError('internal_error', 'The organisation could not be added. Try again.', 500);
        return {
          state: 'terminal',
          name,
          address: 'http://127.0.0.1:8782/',
          page: 'http://127.0.0.1:8782/ui/start',
          command: "CARDEA_HOME='/example/cardea-example-studio' CARDEA_PORT=8782 cardea start",
        };
      },
    };
    renderApp({ path: '/devices', width: 1200, services: services(person, left) });
    const panel = await open(user);
    const apart = await within(panel).findByRole('region', { name: 'Separate Cardeas' });
    await user.click(within(apart).getByRole('button', { name: 'Add an organisation' }));
    await user.type(within(apart).getByRole('textbox'), 'Example Studio{Enter}');
    expect(await within(apart).findByText('The organisation could not be added. Try again.')).toBeTruthy();
    expect((within(apart).getByRole('textbox') as HTMLInputElement).value).toBe('Example Studio');
    fail = false;
    await user.click(within(apart).getByRole('button', { name: 'Add' }));
    expect(await within(apart).findByText(/run this in a terminal here/)).toBeTruthy();
    expect(apart.querySelector('code')?.textContent).toContain('CARDEA_PORT=8782 cardea start');
    expect(within(apart).getByRole('link', { name: 'Open the setup of Example Studio' })).toBeTruthy();
    expect(left).toEqual([]);
  });

  it('works by keyboard on a phone screen: the links, the form, and Escape leaves the form first', async () => {
    const user = userEvent.setup();
    renderApp({ path: '/devices', width: 390, services: services({ installs: async () => SHOWN }) });
    // A summary opens on Enter natively; jsdom does not, so it is clicked as in receptionist-names.
    const panel = await open(user);
    expect(document.querySelector('.shell')?.classList.contains('wide')).toBe(false);
    const add = await within(panel).findByRole('button', { name: 'Add an organisation' });
    // Tab reaches each link, then Add an organisation.
    const reached: string[] = [];
    while (document.activeElement !== add) {
      await user.tab();
      reached.push(document.activeElement?.textContent ?? '');
      if (reached.length > 30) throw new Error('Add an organisation was never reached');
    }
    expect(reached).toEqual(expect.arrayContaining(['Example Garden', 'Example Bakery']));
    await user.keyboard('{Enter}');
    expect(document.activeElement).toBe(within(panel).getByRole('textbox', { name: 'Name of the organisation' }));
    await user.keyboard('{Escape}');
    expect(within(panel).queryByRole('textbox')).toBeNull();
    expect(document.activeElement).toBe(within(panel).getByRole('button', { name: 'Add an organisation' }));
    await user.keyboard('{Escape}');
    expect(document.querySelector('.who')?.hasAttribute('open')).toBe(false);
  });
});

describe('PANT-3702 a separate Cardea that does not answer', () => {
  it('draws the list before the check answers, then shows one that does not answer as not running', async () => {
    const user = userEvent.setup();
    let answer: (running: Record<string, boolean>) => void = () => {};
    const checked = new Promise<Record<string, boolean>>((resolve) => {
      answer = resolve;
    });
    const person = { installs: async () => SHOWN, checkInstalls: () => checked };
    renderApp({ path: '/devices', width: 1200, services: services(person) });
    const panel = await open(user);
    const apart = await within(panel).findByRole('region', { name: 'Separate Cardeas' });
    // The menu is not held up: both are links while the check is still out.
    expect(within(apart).getAllByRole('link')).toHaveLength(2);
    answer({ 'http://127.0.0.1:8762/': false, 'http://127.0.0.1:8772/': true });
    expect(await within(apart).findByText('not running')).toBeTruthy();
    const links = within(apart).getAllByRole('link');
    expect(links.map((one) => one.textContent)).toEqual(['Example Bakery']);
    expect(within(apart).queryByRole('link', { name: 'Example Garden' })).toBeNull();
    expect(within(apart).getByText('Example Garden').closest('a')).toBeNull();
    expect(within(apart).getAllByRole('button', { name: /^Remove/ })).toHaveLength(1);
    expect(within(apart).queryByRole('button', { name: 'Remove Example Bakery from this list' })).toBeNull();
  });

  it('keeps every link when the check cannot be asked', async () => {
    const user = userEvent.setup();
    const person = {
      installs: async () => SHOWN,
      checkInstalls: async (): Promise<Record<string, boolean>> => {
        throw new OperationError('network', 'Cardea could not be reached. Try again.', 0);
      },
    };
    renderApp({ path: '/devices', width: 1200, services: services(person) });
    const panel = await open(user);
    const apart = await within(panel).findByRole('region', { name: 'Separate Cardeas' });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(within(apart).getAllByRole('link')).toHaveLength(2);
    expect(within(apart).queryByText('not running')).toBeNull();
  });

  it('removes one after one question, and Keep or Escape leaves it listed', async () => {
    const user = userEvent.setup();
    const forgotten: string[] = [];
    let fail = true;
    const person = {
      installs: async () => SHOWN,
      checkInstalls: async () => ({ 'http://127.0.0.1:8762/': false, 'http://127.0.0.1:8772/': true }),
      forgetInstall: async (address: string) => {
        forgotten.push(address);
        if (fail)
          throw new OperationError('invalid_input', 'Example Garden is running now, so it stays on the list.', 400);
        return [{ name: 'Example Bakery', address: 'http://127.0.0.1:8772/' }];
      },
    };
    renderApp({ path: '/devices', width: 390, services: services(person) });
    const panel = await open(user);
    const apart = await within(panel).findByRole('region', { name: 'Separate Cardeas' });
    const remove = await within(apart).findByRole('button', { name: 'Remove Example Garden from this list' });

    // Keep: nothing is asked of the server.
    await user.click(remove);
    const question = within(apart).getByRole('group', { name: 'Remove Example Garden?' });
    expect(question.textContent).toContain('Only the entry goes: its folder, files and service stay as they are');
    expect(document.activeElement).toBe(within(question).getByRole('button', { name: 'Keep' }));
    await user.click(within(question).getByRole('button', { name: 'Keep' }));
    expect(within(apart).queryByRole('group')).toBeNull();
    expect(document.activeElement).toBe(
      within(apart).getByRole('button', { name: 'Remove Example Garden from this list' }),
    );
    // Escape leaves the question, not the menu.
    await user.keyboard('{Enter}');
    expect(within(apart).getByRole('group', { name: 'Remove Example Garden?' })).toBeTruthy();
    await user.keyboard('{Escape}');
    expect(within(apart).queryByRole('group')).toBeNull();
    expect(document.querySelector('.who')?.hasAttribute('open')).toBe(true);
    expect(forgotten).toEqual([]);

    // A refusal is said, and the entry stays.
    await user.click(within(apart).getByRole('button', { name: 'Remove Example Garden from this list' }));
    await user.click(within(apart).getByRole('button', { name: 'Remove' }));
    expect(await within(apart).findByText('Example Garden is running now, so it stays on the list.')).toBeTruthy();
    expect(within(apart).getByText('Example Garden')).toBeTruthy();

    fail = false;
    await user.click(within(apart).getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(within(apart).queryByText('Example Garden')).toBeNull());
    expect(forgotten).toEqual(['http://127.0.0.1:8762/', 'http://127.0.0.1:8762/']);
    expect(
      within(apart)
        .getAllByRole('link')
        .map((one) => one.textContent),
    ).toEqual(['Example Bakery']);
    expect(document.activeElement).toBe(within(apart).getByRole('heading', { name: 'Separate Cardeas' }));
  });
});
