// PANT-3425: single-key shortcuts that go quiet while typing and can be switched off, and a colour choice that
// overrides the device's.
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { applyTheme, chooseTheme, savedTheme } from '../../src/app/theme';
import { conversations } from '../support/conversations';
import { createFakeClient, defaultHandlers } from '../support/fake-client';
import { callRow, ENDED } from '../support/records';
import { fakeServices, renderApp } from '../support/render';

afterEach(() => {
  window.localStorage.clear();
  document.head.querySelector('style[data-test]')?.remove();
  document.documentElement.style.colorScheme = '';
});

const app = () =>
  renderApp({
    width: 1200,
    path: '/home',
    services: fakeServices({
      client: createFakeClient({
        ...defaultHandlers(),
        'conversations.list': conversations([callRow(1, ENDED, 5), callRow(2, ENDED, 9)]),
      }).client,
    }),
  });

describe('keyboard shortcuts', () => {
  it('go to a screen, step through its list, find the search box, and stay quiet while typing', async () => {
    const user = userEvent.setup();
    const { location } = app();
    await screen.findByRole('heading', { level: 1, name: 'Home' });
    await user.keyboard('gc');
    expect(location.history.at(-1)).toMatch(/^\/calls/);
    const list = await screen.findByRole('list', { name: 'Conversations' });
    const links = within(list).getAllByRole('link');
    await user.keyboard('j');
    expect(document.activeElement).toBe(links[0]);
    await user.keyboard('jj');
    expect(document.activeElement).toBe(links[1]);
    await user.keyboard('k');
    expect(document.activeElement).toBe(links[0]);
    await user.keyboard('/');
    const box = screen.getByRole('searchbox', { name: 'Search' }) as HTMLInputElement;
    expect(document.activeElement).toBe(box);
    await user.keyboard('gh?');
    expect(box.value).toBe('gh?');
    await waitFor(() => expect(location.history.at(-1)).toMatch(/[?&]q=gh%3F$/));
  });

  it('are listed under "?", and can be switched off there', async () => {
    const user = userEvent.setup();
    const { location } = app();
    await screen.findByRole('heading', { level: 1, name: 'Home' });
    await user.keyboard('?');
    const dialog = await screen.findByRole('dialog', { name: 'Keyboard shortcuts' });
    await user.click(within(dialog).getByRole('checkbox', { name: 'Use single-key shortcuts' }));
    await user.click(within(dialog).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await user.keyboard('gc');
    expect(location.history.at(-1)).toBe('/home');
  });
});

describe('the colour choice', () => {
  it('turns the dark rules on or off over the device, and is kept', () => {
    const style = document.createElement('style');
    style.dataset.test = '';
    style.textContent =
      '@media (prefers-color-scheme: dark) { :root { --x: 1 } } @media (min-width: 1px) { a { top: 0 } }';
    document.head.append(style);
    const media = () => [...(style.sheet?.cssRules ?? [])].map((rule) => (rule as CSSMediaRule).media.mediaText);
    const first = media();
    chooseTheme('dark');
    expect(media()).toEqual(['all', first[1]]);
    expect(savedTheme()).toBe('dark');
    chooseTheme('light');
    expect(media()).toEqual(['not all', first[1]]);
    expect(document.documentElement.style.colorScheme).toBe('light');
    applyTheme('device');
    expect(media()).toEqual(first);
  });
});
