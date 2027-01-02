// s24-screen-shell, S24.04 and S24.05: the call screen's layout on a second monitor (three columns), a tablet (two
// columns and tabs) and a phone (the band and four tabs with counts of what is new), each panel a polite live
// region; and Escape, or the band, blanks every panel until pressed again. Invented meetings and names only.
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { createFakeClient, defaultHandlers } from '../support/fake-client';
import { push } from '../support/live';
import { fakeServices, renderApp } from '../support/render';
import { MEETING, meetingState, note, people, renderScreen, shown } from '../support/screen';
import { mockViewport } from '../support/viewport';

const main = () => screen.getByRole('main', { name: 'Call screen' });
const panels = () => [...main().querySelectorAll<HTMLElement>('[data-panel]')].map((el) => el.dataset.panel);
const tabs = () => screen.queryAllByRole('tab').map((tab) => tab.dataset.tab);

describe('the layout (S24.04)', () => {
  it('shows three columns on a second monitor at 1920 px', async () => {
    mockViewport(1920);
    renderScreen();
    await screen.findByRole('timer');
    expect(main().dataset.layout).toBe('three-columns');
    expect(panels()).toEqual(['notes', 'overview', 'research', 'cardea']);
    expect(tabs()).toEqual([]);
    // What fills by itself is announced; your own notes are not read back to you while you type.
    for (const el of main().querySelectorAll('[data-panel]:not([data-panel="notes"])'))
      expect(el.querySelector('[aria-live="polite"]')).not.toBeNull();
    expect(screen.getByText('Only for you: keep this off a shared screen')).toBeTruthy();
  });

  it('shows Notes and Cardea side by side with Overview and Research in tabs at 1024 px', async () => {
    mockViewport(1024);
    renderScreen();
    await screen.findByRole('timer');
    expect(main().dataset.layout).toBe('two-columns');
    expect(tabs()).toEqual(['overview', 'research']);
    expect(panels()).toEqual(['overview', 'notes', 'cardea']);
    fireEvent.click(screen.getByRole('tab', { name: 'Research' }));
    expect(panels()).toEqual(['research', 'notes', 'cardea']);
  });

  it('shows the band and four tabs with counts of what is new on a 390 px phone', async () => {
    mockViewport(390);
    const { services } = renderScreen();
    await screen.findByRole('timer');
    expect(main().dataset.layout).toBe('tabs');
    expect(tabs()).toEqual(['notes', 'cardea', 'overview', 'research']);
    expect(panels()).toEqual(['overview']);

    push(services, [meetingState(1, 'sitting_in'), note(2, 'n1', 'Ask about the second invoice')]);
    const cardea = screen.getByRole('tab', { name: /Cardea/ });
    expect(cardea.textContent).toBe('Cardea 1 new');
    fireEvent.click(cardea);
    expect(cardea.getAttribute('aria-selected')).toBe('true');
    expect(panels()).toEqual(['cardea']);
    expect(cardea.textContent).toBe('Cardea');
    expect(within(main()).getByText('Ask about the second invoice')).toBeTruthy();

    push(services, [people(3, ['Ada Example'])]);
    expect(screen.getByRole('tab', { name: /Overview/ }).textContent).toBe('Overview 1 new');
  });
});

describe('blanking (S24.05)', () => {
  it('hides every panel on Escape and shows them again on the next Escape', async () => {
    mockViewport(1920);
    const { services } = renderScreen();
    await screen.findByRole('timer');
    push(services, [people(1, ['Ada Example'])]);
    expect(main().textContent).toContain('Ada Example');

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(main().textContent).not.toContain('Ada Example');
    expect(main().textContent).not.toContain('Who is on');
    expect(main().querySelectorAll('.screen-blank')).toHaveLength(4);
    expect(screen.getByRole('button', { name: 'Show panels' }).getAttribute('aria-pressed')).toBe('true');

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(main().textContent).toContain('Ada Example');
    expect(main().querySelectorAll('.screen-blank')).toHaveLength(0);
  });

  it('blanks on a tap on the band, and on its button', async () => {
    mockViewport(390);
    renderScreen();
    await screen.findByRole('timer');
    fireEvent.click(screen.getByText('Only for you: keep this off a shared screen'));
    await waitFor(() => expect(main().querySelectorAll('.screen-blank')).toHaveLength(1));
    fireEvent.click(screen.getByRole('button', { name: 'Show panels' }));
    expect(main().querySelectorAll('.screen-blank')).toHaveLength(0);
  });
});

describe('the route', () => {
  it('opens /screen/<id> in a window of its own, for the receptionist the address names', async () => {
    const fake = createFakeClient({ ...defaultHandlers(), 'screen.show': () => shown() });
    renderApp({
      path: `/screen/${MEETING}?receptionist=back-office`,
      width: 1920,
      services: fakeServices({ client: fake.client }),
    });
    await screen.findByRole('timer');
    expect(screen.getByRole('main', { name: 'Call screen' }).dataset.meeting).toBe(MEETING);
    expect(screen.queryByRole('navigation')).toBeNull();
    expect(fake.calls.find((call) => call.name === 'screen.show')?.input).toEqual({ slug: 'back-office', id: MEETING });
  });
});
