import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { routes } from '../../src/app/routes';
import { POPOUT_FEATURES, POPOUT_NAME } from '../../src/app/Shell';
import { createFakeClient, defaultHandlers } from '../support/fake-client';
import { fakeServices, renderApp } from '../support/render';

const LABELS = [
  'Live',
  'Inbox',
  'Calls',
  'Contacts',
  'Contacts outbox',
  'Levels',
  'Messages',
  'Waiting replies',
  'LinkedIn',
  'Meetings',
  'Talk',
  'Character',
  'Roles',
  'Compare assistants',
  'Settings',
  'Interviews',
  'Approvals',
];

function navLinks() {
  return within(screen.getByRole('navigation', { name: 'Main' }))
    .getAllByRole('link')
    .map((link) => [link.textContent, link.getAttribute('href')]);
}

describe('UI.24 shell layout', () => {
  it('one column when narrow, two panes when wide', async () => {
    const narrow = renderApp({ width: 400 });
    const shell = narrow.container.firstElementChild as HTMLElement;
    expect(shell.dataset.layout).toBe('one-column');
    expect(shell.classList.contains('wide')).toBe(false);
    // The navigation sits at the bottom, after the screen.
    const children = [...shell.children].map((child) => child.tagName.toLowerCase());
    expect(children).toEqual(['header', 'main', 'nav']);
    expect(screen.queryByRole('complementary')).toBeNull();
    // On a phone the bar holds where the daily flows start, and More the rest (PANT-2739, test/app/phone-nav).
    expect(navLinks().map(([label]) => label)).toEqual(['Live', 'Messages', 'Meetings', 'Approvals']);
    expect(within(screen.getByRole('navigation', { name: 'Main' })).getByRole('button', { name: 'More' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Live' }).getAttribute('aria-current')).toBe('page');
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Live');
    narrow.unmount();

    const wide = renderApp({ width: 1200, path: '/calls' });
    const wideShell = wide.container.firstElementChild as HTMLElement;
    expect(wideShell.dataset.layout).toBe('two-pane');
    expect(wideShell.classList.contains('wide')).toBe(true);
    expect([...wideShell.children].map((child) => child.tagName.toLowerCase())).toEqual(['header', 'aside', 'main']);
    expect(within(screen.getByRole('complementary')).getByRole('navigation', { name: 'Main' })).toBeTruthy();
    expect(navLinks()).toEqual(routes.map((route) => [route.label, route.path]));
    expect(navLinks().map(([label]) => label)).toEqual(LABELS);
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Calls');
  });

  it('every route renders its screen and an unknown path goes to Live', async () => {
    const user = userEvent.setup();
    const { location } = renderApp({ path: '/nowhere' });
    await waitFor(() => expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Live'));
    expect(location.history.at(-1)).toBe('/live');
    for (const route of routes) {
      // On a phone a screen outside the bar is in More's sheet.
      if (!route.bar) await user.click(screen.getByRole('button', { name: 'More' }));
      await user.click(screen.getByRole('link', { name: route.label }));
      expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(route.label);
    }
  });

  it.each([
    ['studio', 'studio'],
    ['unavailable', 'front-desk'],
  ])('opens a booking notice for %s within the session', async (target, selected) => {
    const previous = window.location.hash;
    try {
      window.location.hash = `#${target}/bk_example`;
      renderApp({ path: '/meetings' });
      const select = await screen.findByRole('combobox', { name: 'Receptionist' });
      await waitFor(() => expect((select as HTMLSelectElement).value).toBe(selected));
    } finally {
      window.location.hash = previous;
    }
  });

  it('the switcher lists receptionists and pop out opens a narrow window', async () => {
    const user = userEvent.setup();
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    renderApp();
    const select = await screen.findByRole('combobox');
    await waitFor(() => expect((select as HTMLSelectElement).value).toBe('front-desk'));
    expect(
      within(select)
        .getAllByRole('option')
        .map((option) => option.textContent),
    ).toEqual(['front-desk', 'studio']);
    await user.selectOptions(select, 'studio');
    expect((select as HTMLSelectElement).value).toBe('studio');

    await user.click(screen.getByRole('button', { name: 'Pop out' }));
    expect(open).toHaveBeenCalledWith('/live', POPOUT_NAME, POPOUT_FEATURES);
    expect(POPOUT_FEATURES).toContain('width=400');
    expect(POPOUT_FEATURES).toContain('height=720');
    open.mockRestore();
  });

  it('a new install with no receptionist opens the setup wizard, and the switcher appears once one exists', async () => {
    const user = userEvent.setup();
    let receptionists: { slug: string; level: string }[] = [];
    const { client } = createFakeClient({ ...defaultHandlers(), 'receptionist.list': () => ({ receptionists }) });
    const { location } = renderApp({ services: fakeServices({ client }) });
    await waitFor(() => expect(location.history.at(-1)).toBe('/settings/setup'));
    expect(screen.queryByRole('combobox', { name: 'Receptionist' })).toBeNull();

    // The wizard created the first receptionist; the next move reads the list again and Live stays.
    receptionists = [{ slug: 'studio', level: 'screening' }];
    await user.click(screen.getByRole('link', { name: 'Live' }));
    const select = await screen.findByRole('combobox', { name: 'Receptionist' });
    await waitFor(() => expect((select as HTMLSelectElement).value).toBe('studio'));
    expect(location.history.at(-1)).toBe('/live');
  });
});
