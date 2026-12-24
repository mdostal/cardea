import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { CallOutcome } from '../../src/api/operations';
import { Calls } from '../../src/screens/Calls';
import { createFakeClient, defaultHandlers } from '../support/fake-client';
import { push } from '../support/live';
import { NO_FIT_MESSAGE } from '../support/recorded';
import { callRow, ENDED, FORWARDED, NOW, taken } from '../support/records';
import { fakeServices } from '../support/render';
import { renderScreen } from '../support/screens';

const DAY = 24 * 60;
const NOT_REACHED: CallOutcome = { kind: 'forwarded', targetId: 'front-desk', mode: 'cold', reached: 'no' };

// Five calls with the three outcome kinds, out of order; the last one is two days old.
const CALLS = [
  callRow(1, taken('m-1'), 30, 95),
  callRow(2, FORWARDED, 5, 61),
  callRow(3, ENDED, 50, 300),
  callRow(4, NOT_REACHED, 15, 42),
  callRow(5, taken('m-5'), 2 * DAY, 125),
];

function rows() {
  return within(screen.getByRole('list', { name: 'Calls' })).queryAllByRole('listitem');
}

describe('UI.62 call list', () => {
  it('list, filter and the pinned live call', async () => {
    const { client, calls } = createFakeClient({ ...defaultHandlers(), 'calls.list': () => ({ calls: CALLS }) });
    const services = fakeServices({ client });
    const { location } = renderScreen(<Calls now={() => NOW} />, { services, path: '/calls' });

    // Newest first, each with its outcome and duration.
    await waitFor(() => expect(rows()).toHaveLength(5));
    expect(rows().map((row) => row.dataset.call)).toEqual(['c-0002', 'c-0004', 'c-0001', 'c-0003', 'c-0005']);
    expect(rows().map((row) => row.dataset.outcome)).toEqual([
      'forwarded',
      'forwarded',
      'message_taken',
      'ended',
      'message_taken',
    ]);
    const first = rows()[0] as HTMLElement;
    expect(first.querySelector('.badge')?.textContent).toBe('Put through to front-desk');
    expect(first.querySelector('.badge')?.classList.contains('ok')).toBe(true);
    expect(first.querySelector('.duration')?.textContent).toBe('01:01');
    expect(rows()[2]?.querySelector('.badge')?.classList.contains('info')).toBe(true);
    expect(rows()[3]?.querySelector('.badge')?.textContent).toBe('Ended: limit reached');
    expect(rows()[3]?.querySelector('.duration')?.textContent).toBe('05:00');
    expect(calls.find((c) => c.name === 'calls.list')?.input).toEqual({ slug: 'front-desk', limit: 50 });

    // The outcome filter narrows the rows, and "today" drops the old call.
    const user = userEvent.setup();
    await user.selectOptions(screen.getByRole('combobox', { name: 'Outcome' }), 'message_taken');
    expect(rows().map((row) => row.dataset.call)).toEqual(['c-0001', 'c-0005']);
    await user.selectOptions(screen.getByRole('combobox', { name: 'When' }), 'today');
    expect(rows().map((row) => row.dataset.call)).toEqual(['c-0001']);
    await user.selectOptions(screen.getByRole('combobox', { name: 'Outcome' }), 'all');
    expect(rows().map((row) => row.dataset.call)).toEqual(['c-0002', 'c-0004', 'c-0001', 'c-0003']);

    // A call in progress is pinned on top with the accent dot, and opens the live panel.
    push(services, NO_FIT_MESSAGE.slice(0, 3));
    const pinned = rows()[0] as HTMLElement;
    expect(pinned.dataset.live).toBeTruthy();
    expect(pinned.querySelector('.dot')).not.toBeNull();
    expect(pinned.querySelector('.untrusted.inline')).not.toBeNull();
    await user.click(within(pinned).getByRole('link', { name: 'Live call, open the live panel' }));
    expect(location.history.at(-1)).toBe('/live');

    // A row opens its call.
    await user.click(within(rows()[1] as HTMLElement).getByRole('link'));
    expect(location.history.at(-1)).toBe('/calls/c-0002');
  });

  it('load more asks for a longer page', async () => {
    const page = (limit: number) => Array.from({ length: limit }, (_, i) => callRow(i + 1, ENDED, i + 1));
    const { client, calls } = createFakeClient({
      ...defaultHandlers(),
      'calls.list': ({ limit }) => ({ calls: page(limit ?? 50) }),
    });
    renderScreen(<Calls now={() => NOW} />, { services: fakeServices({ client }) });
    await waitFor(() => expect(rows()).toHaveLength(50));
    await userEvent.setup().click(screen.getByRole('button', { name: 'Load more' }));
    await waitFor(() => expect(rows()).toHaveLength(100));
    expect(calls.filter((c) => c.name === 'calls.list').map((c) => c.input)).toEqual([
      { slug: 'front-desk', limit: 50 },
      { slug: 'front-desk', limit: 100 },
    ]);
  });
});
