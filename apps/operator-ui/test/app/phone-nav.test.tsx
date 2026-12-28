// PANT-2739: on a 390 × 844 phone the bottom bar was one row 725 px wide, and Meetings, Talk, Character, Settings and
// Approvals sat off its right edge with nothing to show there was more (found by the Ariadne judge, PANT-2703). Now
// the bar holds the screens where the daily flows start and More opens a sheet with the rest: every screen is at most
// two taps from every screen, each target is at least 44 px, and from 900 px the navigation is as it was.
// PANT-3419: the menu has eight entries; the bar holds Home, Talk, Conversations and Calendar, More the other four,
// and a screen under an entry with several is one tab further. PANT-3659: Meetings is an entry of its own, in More.
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { routes, sections } from '../../src/app/routes';
import { declared, tokens } from '../support/contrast';
import { createFakeClient, defaultHandlers } from '../support/fake-client';
import { messageRow, messagesUntrusted, messageText } from '../support/records';
import { fakeServices, renderApp } from '../support/render';

/** The phone the Ariadne judge measures with (390 × 844); only the width reaches the layout. */
const PHONE = 390;
const BAR = ['Home', 'Talk', 'Conversations', 'Calendar', 'More'];
const MORE = ['Meetings', 'Contacts', 'Knowledge', 'Assistants', 'Phone numbers', 'Settings'];

/** A navigation item's name is its label, followed by a count when it has one (so Contacts is not Contacts outbox). */
const named = (label: string) => (name: string) =>
  name === label || (name.startsWith(label) && /^[ ,]*\d/.test(name.slice(label.length)));

const mainNav = () => screen.getByRole('navigation', { name: 'Main' });

/** The bar's own items (the sheet's list sits inside More's item, so only the first level counts). */
function barItems(): HTMLElement[] {
  const list = mainNav().querySelector(':scope > ul');
  return [...(list?.children ?? [])].map((item) => item.firstElementChild as HTMLElement);
}

/** The visible label of a bar item, without its count. */
const label = (item: HTMLElement) => item.querySelector(':scope > span:not(.badge)')?.textContent ?? '';

/**
 * Goes to a screen the way a person on the phone would, and returns the taps it took: the link in the bar, or More
 * and then the link in its sheet.
 */
async function tapTo(user: ReturnType<typeof userEvent.setup>, target: string): Promise<number> {
  const direct = barItems().find((item) => item.tagName === 'A' && label(item) === target);
  if (direct) {
    await user.click(direct);
    return 1;
  }
  await user.click(within(mainNav()).getByRole('button', { name: 'More' }));
  const sheet = screen.getByRole('dialog', { name: 'More' });
  await user.click(within(sheet).getByRole('link', { name: named(target) }));
  return 2;
}

describe('PANT-2739 navigation on a 390 px phone', () => {
  it('the bar holds four screens and More, each with an equal share of the width at least', () => {
    renderApp({ width: PHONE });
    const shell = document.querySelector('.shell') as HTMLElement;
    expect(shell.dataset.layout).toBe('one-column');
    expect(barItems().map(label)).toEqual(BAR);
    expect(barItems().map((item) => item.tagName)).toEqual(['A', 'A', 'A', 'A', 'BUTTON']);
    // Five items in 390 px: 78 px each if shared out evenly, far more than a touch target.
    expect(PHONE / BAR.length).toBeGreaterThanOrEqual(44);
    // The bar and the sheet together hold every entry, once each.
    expect([...BAR.slice(0, -1), ...MORE].sort()).toEqual(sections.map((section) => section.label).sort());
    // Nothing of the sheet is in the page until More is pressed.
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(within(mainNav()).getByRole('button', { name: 'More' }).getAttribute('aria-expanded')).toBe('false');
  });

  it('every entry is at most two taps from every screen, and every screen one tab further', async () => {
    const user = userEvent.setup();
    const { client } = createFakeClient({
      ...defaultHandlers(),
      'channels.list': () => ({ channels: [{ adapter: 'channel.gmail', state: 'running' }] }),
    });
    const { location } = renderApp({ width: PHONE, services: fakeServices({ client }) });
    let most = 0;
    for (const start of routes) {
      for (const section of sections) {
        act(() => location.navigate(start.path));
        await waitFor(() => expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(start.label));
        const taps = await tapTo(user, section.label);
        most = Math.max(most, taps);
        expect(taps, `${start.label} to ${section.label}`).toBeLessThanOrEqual(2);
        expect(location.history.at(-1)).toBe(section.path);
        // The sheet closes behind the choice.
        expect(screen.queryByRole('dialog')).toBeNull();
      }
    }
    expect(most).toBe(2);
    for (const section of sections) {
      for (const target of section.screens) {
        act(() => location.navigate(section.path));
        if (section.screens.length > 1) {
          const kind = section.path === '/calls' && !['/waiting', '/live'].includes(target.path);
          const tabs = screen.getByRole('navigation', {
            name: kind ? 'Conversation kinds' : `${section.label} screens`,
          });
          await user.click(
            await within(tabs).findByRole('link', { name: named(target.path === '/calls' ? 'Calls' : target.label) }),
          );
        }
        expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(target.label);
        expect(location.history.at(-1)).toBe(target.path);
      }
    }
  });

  it('More opens a sheet with the other entries; Close, Escape and a tap outside close it', async () => {
    const user = userEvent.setup();
    renderApp({ width: PHONE });
    const more = within(mainNav()).getByRole('button', { name: 'More' });
    expect(more.getAttribute('aria-haspopup')).toBe('dialog');

    await user.click(more);
    let sheet = screen.getByRole('dialog', { name: 'More' }) as HTMLDialogElement;
    expect(sheet.open).toBe(true);
    expect(more.getAttribute('aria-expanded')).toBe('true');
    expect(more.getAttribute('aria-controls')).toBe(sheet.id);
    expect(within(sheet).getByRole('heading', { level: 2 }).textContent).toBe('More');
    // The sheet is outside the bar, with a navigation of its own.
    expect(mainNav().contains(sheet)).toBe(false);
    expect(within(sheet).getByRole('navigation', { name: 'More screens' })).toBeTruthy();
    expect(
      within(sheet)
        .getAllByRole('link')
        .map((link) => link.textContent),
    ).toEqual([...MORE, 'Add another receptionist']);
    await user.click(within(sheet).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(more.getAttribute('aria-expanded')).toBe('false');

    await user.click(more);
    sheet = screen.getByRole('dialog', { name: 'More' }) as HTMLDialogElement;
    act(() => {
      sheet.dispatchEvent(new Event('cancel', { cancelable: true }));
    });
    expect(screen.queryByRole('dialog')).toBeNull();

    // A tap on the backdrop lands on the dialog itself, outside its box. One on its content, or on its padding
    // (the dialog itself, inside its box), does not close it.
    await user.click(more);
    sheet = screen.getByRole('dialog', { name: 'More' }) as HTMLDialogElement;
    sheet.getBoundingClientRect = () => DOMRect.fromRect({ x: 0, y: 500, width: PHONE, height: 344 });
    await user.click(within(sheet).getByRole('heading', { level: 2 }));
    fireEvent.click(sheet, { clientX: 10, clientY: 520 });
    expect(screen.getByRole('dialog', { name: 'More' })).toBeTruthy();
    fireEvent.click(sheet, { clientX: 10, clientY: 200 });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('More is marked when the open screen is in its sheet, and keeps its name', async () => {
    const user = userEvent.setup();
    renderApp({ width: PHONE, path: '/settings' });
    const more = within(mainNav()).getByRole('button', { name: 'More' });
    expect(more.dataset.current).toBe('true');
    expect(barItems().filter((item) => item.getAttribute('aria-current') === 'page')).toEqual([]);
    await user.click(more);
    const sheet = screen.getByRole('dialog', { name: 'More' });
    expect(within(sheet).getByRole('link', { name: 'Settings' }).getAttribute('aria-current')).toBe('page');
    expect(within(sheet).getByRole('link', { name: 'Contacts' }).getAttribute('aria-current')).toBeNull();
    await user.click(within(sheet).getByRole('link', { name: 'Contacts' }));
    expect(more.dataset.current).toBe('true');

    await user.click(barItems()[0] as HTMLElement);
    expect(more.dataset.current).toBeUndefined();
    expect(more.textContent).toBe('More');
    expect(barItems()[0]?.getAttribute('aria-current')).toBe('page');
  });

  it('both counts stay in the bar', async () => {
    const texts = [1, 2].map(messageText);
    const fake = createFakeClient({
      ...defaultHandlers(),
      'messages.list': () => ({
        kind: 'done',
        data: { messages: [messageRow(1, false, 10), messageRow(2, false, 20)] },
        untrusted: messagesUntrusted(texts),
      }),
      'approvals.list': () => ({
        approvals: [
          { id: 'apr-0001', summary: 'Rotate the operator token', surface: 'api', expires_at: '2999-01-01T00:00:00Z' },
        ],
      }),
    });
    renderApp({ width: PHONE, services: fakeServices({ client: fake.client }) });
    await waitFor(() =>
      expect(within(mainNav()).getByRole('link', { name: /^Conversations\W*2 unread$/ })).toBeTruthy(),
    );
    await waitFor(() => expect(within(mainNav()).getByTestId('waiting-badge').textContent).toContain('1'));
    const bar = barItems();
    expect(bar.some((item) => item.contains(screen.getByTestId('waiting-badge')))).toBe(true);
    expect(bar.some((item) => item.querySelector('.nav-badge[data-unread="2"]'))).toBe(true);
  });

  it('every control of the bar and the sheet is a touch target of 44 px or more', () => {
    const touch = tokens('light')['--touch'];
    expect(Number.parseFloat(touch ?? '0')).toBeGreaterThanOrEqual(44);
    expect(touch).toMatch(/px$/);
    expect(declared('.nav a')['min-height']).toBe('var(--touch)');
    expect(declared('.nav-more')['min-height']).toBe('var(--touch)');
    expect(declared('.nav-more').width).toBe('100%');
    expect(declared('.shell:not(.wide) .nav li')['min-width']).toBe('var(--touch)');
    // The bar's items grow to share the width, never narrower than their content.
    expect(declared('.nav li').flex).toBe('1 0 auto');
    expect(declared('.nav-sheet-list a')['min-height']).toBe('var(--touch)');
    expect(declared('.btn')['min-height']).toBe('var(--touch)');
    expect(declared('.btn')['min-width']).toBe('var(--touch)');
    expect(declared('.section-tabs a')['min-height']).toBe('var(--touch)');
  });
});

describe('PANT-2739 the navigation from 900 px', () => {
  it.each([900, 1440])('at %i px: every entry in the side navigation, in order, and no More', (width) => {
    renderApp({ width });
    const nav = within(screen.getByRole('complementary')).getByRole('navigation', { name: 'Main' });
    expect(
      within(nav)
        .getAllByRole('link')
        .map((link) => link.textContent),
    ).toEqual(sections.map((section) => section.label));
    // Nine with Knowledge (PANT-3520) and Phone numbers (PANT-3521), both needed before a first call; ten with
    // Meetings (PANT-3659, the story s29-meetings-page asks for an entry of its own). Add no eleventh.
    expect(sections.length).toBeLessThanOrEqual(10);
    expect(within(nav).queryByRole('button')).toBeNull();
  });
});
