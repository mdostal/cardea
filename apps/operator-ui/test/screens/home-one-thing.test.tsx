// PANT-3645: Home shows one main thing to do. While "Get it ready" shows, the title adds no "Switch answering on"
// (it stays the list's last step); hiding the list brings it back. What it does for you and adding the app come
// last, closed. From 700 to 1023 px the menu is a rail of icons with their names; from 1024 px the full side menu.
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { ANSWERING } from '../../src/app/connections';
import { createFakeClient, defaultHandlers } from '../support/fake-client';
import { fakeServices, renderApp } from '../support/render';

// Not answering yet, nothing set up, never talked to: "Get it ready" shows.
function newInstall() {
  const { client } = createFakeClient({
    ...defaultHandlers(),
    'settings.show': () => ({
      receptionist: 'front-desk',
      revision: 1,
      knowledge_entries: [],
      settings: [{ setting: ANSWERING, value: false }],
      adapters: [],
    }),
    'calls.list': () => ({ calls: [] }),
  } as never);
  return fakeServices({ client });
}

beforeEach(() => window.localStorage.clear());

function head(): HTMLElement {
  const title = screen.getByRole('heading', { level: 1 });
  return title.closest('.home-head') as HTMLElement;
}

describe('PANT-3645 Home with one thing to do', () => {
  it('while Get it ready shows, the title has no button and the switch is the last step', async () => {
    renderApp({ path: '/home', services: newInstall() });
    const steps = await screen.findByRole('region', { name: 'Get it ready' });
    const names = within(steps)
      .getAllByRole('listitem')
      .map((item) => item.querySelector('strong')?.textContent);
    expect(names.at(-1)).toBe('Switch answering on');
    expect(within(head()).queryByRole('link')).toBeNull();
    expect(within(head()).queryByRole('button')).toBeNull();
  });

  it('once the list is hidden, the title offers the switch again', async () => {
    const user = userEvent.setup();
    renderApp({ path: '/home', services: newInstall() });
    const steps = await screen.findByRole('region', { name: 'Get it ready' });
    await user.click(within(steps).getByRole('button', { name: 'Hide this list' }));
    await waitFor(() => expect(within(head()).getByRole('link', { name: 'Switch answering on' })).toBeTruthy());
  });

  it('What it does for you and adding the app come last, closed', async () => {
    renderApp({ path: '/home', services: newInstall() });
    await screen.findByRole('region', { name: 'Get it ready' });
    const what = await screen.findByRole('region', { name: /What it does for you/ });
    const cards = [...document.querySelectorAll('#main section.card[aria-labelledby]')];
    const lastTwo = cards.slice(-2).map((card) => card.getAttribute('aria-labelledby'));
    expect(lastTwo[0]).toBe('what-it-does-title');
    expect(what.querySelector('details')?.open).toBe(false);
    expect(what.closest('.home-columns')).toBeNull();
  });
});

describe('PANT-3645 menu by width', () => {
  it.each([
    [400, 'one-column'],
    [800, 'rail'],
    [1023, 'rail'],
    [1024, 'two-pane'],
  ])('at %i px the layout is %s', async (width, layout) => {
    renderApp({ path: '/home', width });
    await screen.findByRole('heading', { level: 1 });
    const shell = document.querySelector('.shell') as HTMLElement;
    expect(shell.dataset.layout).toBe(layout);
    expect(shell.classList.contains('rail')).toBe(layout === 'rail');
    // The rail keeps every entry's name next to its icon; the find button belongs to the full menu.
    if (layout === 'rail') expect(screen.queryByRole('button', { name: /Find a page/ })).toBeNull();
  });
});
