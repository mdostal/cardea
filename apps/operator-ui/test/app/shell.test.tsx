import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { routes, sections } from '../../src/app/routes';
import { POPOUT_FEATURES, POPOUT_NAME } from '../../src/app/Shell';
import { createFakeClient, defaultHandlers } from '../support/fake-client';
import { fakeServices, renderApp } from '../support/render';

/** The menu: nine entries (PANT-3419, PANT-3520, PANT-3521). */
const LABELS = [
  'Home',
  'Talk',
  'Conversations',
  'Calendar',
  'Contacts',
  'Knowledge',
  'Assistants',
  'Phone numbers',
  'Settings',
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
    // On a phone the bar holds the first four entries, and More the rest (PANT-2739, test/app/phone-nav).
    expect(navLinks().map(([label]) => label)).toEqual(['Home', 'Talk', 'Conversations', 'Calendar']);
    expect(within(screen.getByRole('navigation', { name: 'Main' })).getByRole('button', { name: 'More' })).toBeTruthy();
    // Live is a screen of Conversations: the entry is marked, and its tab.
    const main = screen.getByRole('navigation', { name: 'Main' });
    expect(within(main).getByRole('link', { name: 'Conversations' }).getAttribute('aria-current')).toBe('page');
    const tabs = screen.getByRole('navigation', { name: 'Conversations screens' });
    expect(within(tabs).getByRole('link', { name: 'Live' }).getAttribute('aria-current')).toBe('page');
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Live');
    narrow.unmount();

    const wide = renderApp({ width: 1200, path: '/calls' });
    const wideShell = wide.container.firstElementChild as HTMLElement;
    expect(wideShell.dataset.layout).toBe('two-pane');
    expect(wideShell.classList.contains('wide')).toBe(true);
    expect([...wideShell.children].map((child) => child.tagName.toLowerCase())).toEqual(['header', 'aside', 'main']);
    expect(within(screen.getByRole('complementary')).getByRole('navigation', { name: 'Main' })).toBeTruthy();
    expect(navLinks()).toEqual(sections.map((section) => [section.label, section.path]));
    expect(navLinks().map(([label]) => label)).toEqual(LABELS);
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Conversations');
  });

  it('every screen renders under its entry and an unknown path goes to Home', async () => {
    const user = userEvent.setup();
    const { location } = renderApp({ path: '/nowhere' });
    await waitFor(() => expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Home'));
    expect(location.history.at(-1)).toBe('/home');
    for (const section of sections) {
      // On a phone an entry outside the bar is in More's sheet.
      if (!section.bar) await user.click(screen.getByRole('button', { name: 'More' }));
      await user.click(
        within(screen.getAllByRole('navigation').at(-1) as HTMLElement).getByRole('link', { name: section.label }),
      );
      for (const route of section.screens) {
        if (section.screens.length > 1) {
          const tabs = screen.getByRole('navigation', { name: `${section.label} screens` });
          await user.click(within(tabs).getByRole('link', { name: route.label }));
        }
        expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(route.label);
      }
    }
  });

  it('every old address still opens its screen', async () => {
    for (const route of routes) {
      const app = renderApp({ path: route.path });
      await waitFor(() => expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(route.label));
      expect(app.location.history.at(-1)).toBe(route.path);
      app.unmount();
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
    const select = await screen.findByRole('combobox', { name: 'Receptionist' });
    await waitFor(() => expect((select as HTMLSelectElement).value).toBe('front-desk'));
    expect(
      within(select)
        .getAllByRole('option')
        .map((option) => option.textContent),
    ).toEqual(['front-desk', 'studio']);
    await user.selectOptions(select, 'studio');
    expect((select as HTMLSelectElement).value).toBe('studio');

    await user.click(screen.getByRole('button', { name: 'Pop out the live view' }));
    expect(open).toHaveBeenCalledWith('/live', POPOUT_NAME, POPOUT_FEATURES);
    expect(POPOUT_FEATURES).toContain('width=400');
    expect(POPOUT_FEATURES).toContain('height=720');
    open.mockRestore();
  });

  it('a new install with no receptionist opens the start page, and its name appears once one exists', async () => {
    const user = userEvent.setup();
    let receptionists: { slug: string; level: string }[] = [];
    const { client } = createFakeClient({ ...defaultHandlers(), 'receptionist.list': () => ({ receptionists }) });
    const { location } = renderApp({ path: '/home', services: fakeServices({ client }) });
    await waitFor(() => expect(location.history.at(-1)).toMatch(/^\/start\/(company|receptionist|talk|connect)$/));
    expect(screen.queryByRole('combobox', { name: 'Receptionist' })).toBeNull();

    // Setup created the first receptionist; the next move reads the list again and Home stays.
    receptionists = [{ slug: 'studio', level: 'screening' }];
    await user.click(screen.getByRole('link', { name: 'Home' }));
    // One receptionist: its name shows, with nothing to choose.
    expect(await screen.findByText('studio')).toBeTruthy();
    expect(screen.queryByRole('combobox', { name: 'Receptionist' })).toBeNull();
    expect(location.history.at(-1)).toBe('/home');
  });
});
