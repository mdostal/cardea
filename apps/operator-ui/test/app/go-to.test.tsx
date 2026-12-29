// PANT-3612: Ctrl K opens a box that goes to any page, any part of Settings or another receptionist.
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { createFakeClient, defaultHandlers } from '../support/fake-client';
import { fakeServices, renderApp } from '../support/render';

describe('Find a page', () => {
  it('opens with Ctrl K, finds a page by another word for it, and goes there with Enter', async () => {
    const user = userEvent.setup();
    const { location } = renderApp({ path: '/home', width: 1200 });
    await user.keyboard('{Control>}k{/Control}');
    const box = screen.getByRole('combobox', { name: 'Find a page' });
    await user.type(box, 'calendly');
    const options = within(screen.getByRole('listbox', { name: 'Pages' })).getAllByRole('option');
    expect(options.map((one) => one.textContent)).toEqual(['Connect your calendarCalendar']);
    expect(box.getAttribute('aria-activedescendant')).toBe(options[0]?.id);
    await user.keyboard('{Enter}');
    expect(location.history.at(-1)).toBe('/settings/reconfigure/booking');
    expect(screen.queryByRole('combobox', { name: 'Find a page' })).toBeNull();
  });

  it('moves with the arrows, says when nothing matches, and Escape closes it', async () => {
    const user = userEvent.setup();
    renderApp({ path: '/home', width: 1200 });
    await user.click(screen.getByRole('button', { name: 'Find a page Ctrl K' }));
    const box = screen.getByRole('combobox', { name: 'Find a page' });
    expect(
      within(screen.getByRole('listbox', { name: 'Pages' }))
        .getAllByRole('option')[0]
        ?.getAttribute('aria-selected'),
    ).toBe('true');
    await user.type(box, '{ArrowDown}');
    expect(
      within(screen.getByRole('listbox', { name: 'Pages' }))
        .getAllByRole('option')[1]
        ?.getAttribute('aria-selected'),
    ).toBe('true');
    await user.type(box, 'zzz');
    expect(within(screen.getByRole('listbox', { name: 'Pages' })).queryAllByRole('option')).toEqual([]);
    expect(screen.getByText('Nothing by that name.')).toBeTruthy();
    act(() => box.closest('dialog')?.dispatchEvent(new Event('cancel', { cancelable: true })));
    await waitFor(() => expect(screen.queryByRole('combobox', { name: 'Find a page' })).toBeNull());
  });

  it('switches to another receptionist', async () => {
    const user = userEvent.setup();
    const receptionists = [
      { slug: 'front-desk', level: 'screening' },
      { slug: 'studio', level: 'screening' },
    ];
    const { client } = createFakeClient({ ...defaultHandlers(), 'receptionist.list': () => ({ receptionists }) });
    renderApp({ path: '/home', services: fakeServices({ client }) });
    await waitFor(() => expect(document.querySelector('.who-open[data-receptionist="front-desk"]')).toBeTruthy());
    await user.keyboard('{Control>}k{/Control}');
    await user.type(screen.getByRole('combobox', { name: 'Find a page' }), 'studio');
    await user.click(within(screen.getByRole('listbox', { name: 'Pages' })).getByRole('option', { name: /studio/ }));
    await waitFor(() => expect(document.querySelector('.who-open[data-receptionist="studio"]')).toBeTruthy());
  });
});
