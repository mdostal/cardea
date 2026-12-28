import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { routes, sections } from '../../src/app/routes';
import { POPOUT_FEATURES, POPOUT_NAME } from '../../src/app/Shell';
import { createFakeClient, defaultHandlers } from '../support/fake-client';
import { clientOf, meeting, meetingsServer } from '../support/meetings';
import { fakeServices, renderApp } from '../support/render';

/** The menu: ten entries (PANT-3419, PANT-3520, PANT-3521); Meetings is its own entry (PANT-3659). */
const LABELS = [
  'Home',
  'Talk',
  'Conversations',
  'Meetings',
  'Calendar',
  'Contacts',
  'Knowledge',
  'Assistants',
  'Phone numbers',
  'Settings',
];

const chosen = () => document.querySelector<HTMLElement>('.who > summary');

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
    // First the link that skips the frame for a keyboard.
    expect(children).toEqual(['a', 'header', 'main', 'nav']);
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
    expect([...wideShell.children].map((child) => child.tagName.toLowerCase())).toEqual([
      'a',
      'header',
      'aside',
      'main',
    ]);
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
          if (section.path === '/calls' && route.path === '/inbox') continue;
          const conversations = section.path === '/calls';
          const group = conversations && ['/live', '/waiting'].includes(route.path);
          if (conversations && !group) await user.click(screen.getByRole('link', { name: 'All' }));
          const tabs = screen.getByRole('navigation', {
            name: conversations && !group ? 'Conversation kinds' : `${section.label} screens`,
          });
          await user.click(
            within(tabs).getByRole('link', {
              name: route.path === '/waiting' ? /^Waiting/ : route.path === '/calls' ? 'Calls' : route.label,
            }),
          );
        }
        expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(route.label);
      }
    }
  });

  it.each([
    ['channel.gmail', true],
    ['channel.imap', true],
    ['channel.slack', false],
  ] as const)('offers mail for %s only with a mailbox', async (adapter, offered) => {
    const { client, calls } = createFakeClient({
      ...defaultHandlers(),
      'channels.list': () => ({ channels: [{ adapter, state: 'running' }] }),
    });
    renderApp({ path: '/calls', width: 390, services: fakeServices({ client }) });
    await waitFor(() => expect(calls.some((c) => c.name === 'channels.list')).toBe(true));
    const kinds = within(screen.getByRole('navigation', { name: 'Conversation kinds' }));
    if (offered) expect(await kinds.findByText('Mail threads')).toBeTruthy();
    else expect(kinds.queryByText('Mail threads')).toBeNull();
  });

  it('opens only the addressed meeting details', async () => {
    const client = clientOf(meetingsServer([meeting('one', 10), meeting('two', 20)]));
    renderApp({ path: '/meetings/two', services: fakeServices({ client }) });
    await waitFor(() =>
      expect(document.querySelector('[data-meeting="two"] [aria-expanded="true"]')?.textContent).toBe('Details'),
    );
    expect(document.querySelector('[data-meeting="one"] [aria-expanded="true"]')).toBeNull();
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
      await waitFor(() => expect(chosen()?.dataset.receptionist).toBe(selected));
    } finally {
      window.location.hash = previous;
    }
  });

  it('the switcher lists receptionists and pop out opens a narrow window', async () => {
    const user = userEvent.setup();
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    renderApp();
    await waitFor(() => expect(chosen()?.dataset.receptionist).toBe('front-desk'));
    await user.click(chosen() as HTMLElement);
    const menu = await screen.findByRole('region', { name: 'Receptionists' });
    await user.click(within(menu).getByRole('button', { name: 'studio' }));
    expect(chosen()?.dataset.receptionist).toBe('studio');

    await user.click(screen.getByRole('button', { name: 'Pop out the live view' }));
    expect(open).toHaveBeenCalledWith('/live', POPOUT_NAME, POPOUT_FEATURES);
    expect(POPOUT_FEATURES).toContain('width=400');
    expect(POPOUT_FEATURES).toContain('height=720');
    open.mockRestore();
  });

  it('a new install with no receptionist opens the start page, and its name appears once one exists', async () => {
    const _user = userEvent.setup();
    let receptionists: { slug: string; level: string }[] = [];
    const { client } = createFakeClient({ ...defaultHandlers(), 'receptionist.list': () => ({ receptionists }) });
    const { location } = renderApp({ path: '/home', services: fakeServices({ client }) });
    await waitFor(() => expect(location.history.at(-1)).toMatch(/^\/start\/(company|receptionist|talk|connect)$/));
    expect(chosen()).toBeNull();

    // Setting up has no menu to wander off into.
    expect(screen.queryByRole('navigation', { name: 'Main' })).toBeNull();

    // Setup created the first receptionist; the next move reads the list again and Home stays.
    receptionists = [{ slug: 'studio', level: 'screening' }];
    act(() => location.navigate('/home'));
    expect(await screen.findByText('studio')).toBeTruthy();
    expect(location.history.at(-1)).toBe('/home');
  });
});
