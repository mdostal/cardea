import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { CallOutcome } from '../../src/api/operations';
import { Calls } from '../../src/screens/Calls';
import { createFakeClient, defaultHandlers } from '../support/fake-client';
import { push } from '../support/live';
import { NO_FIT_MESSAGE } from '../support/recorded';
import { callRow, done, ENDED, FORWARDED, NOW, taken } from '../support/records';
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
  const list = screen.queryByRole('list', { name: 'Calls' });
  return list ? within(list).queryAllByRole('listitem') : [];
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
    await user.click(screen.getByRole('button', { name: /^Message taken / }));
    expect(rows().map((row) => row.dataset.call)).toEqual(['c-0001', 'c-0005']);
    await user.selectOptions(screen.getByRole('combobox', { name: 'When' }), 'today');
    expect(rows().map((row) => row.dataset.call)).toEqual(['c-0001']);
    await user.click(screen.getByRole('button', { name: /^All / }));
    expect(rows().map((row) => row.dataset.call)).toEqual(['c-0002', 'c-0004', 'c-0001', 'c-0003']);

    // A call in progress is pinned on top with the accent dot, and opens the live panel.
    push(services, NO_FIT_MESSAGE.slice(0, 3));
    const live = screen.getByRole('list', { name: 'Live now' });
    const pinned = within(live).getByRole('listitem');
    expect(live.compareDocumentPosition(screen.getByRole('list', { name: 'Calls' })) & 4).toBeTruthy();
    expect(pinned.dataset.live).toBeTruthy();
    expect(pinned.querySelector('.dot')).not.toBeNull();
    expect(pinned.querySelector('.untrusted.inline')).not.toBeNull();
    await user.click(within(pinned).getByRole('link', { name: 'Live call, open the live panel' }));
    expect(location.history.at(-1)).toBe('/live/stub-1');

    // A row opens its call.
    await user.click(within(rows()[0] as HTMLElement).getByRole('link'));
    expect(location.history.at(-1)).toBe('/calls/c-0002');
  });

  it('keeps the filters and the order in the address, and opens with them (PANT-3612)', async () => {
    const { client } = createFakeClient({ ...defaultHandlers(), 'calls.list': () => ({ calls: CALLS }) });
    const { location } = renderScreen(<Calls now={() => NOW} />, {
      services: fakeServices({ client }),
      path: '/calls?outcome=message_taken&sort=longest',
    });
    await waitFor(() => expect(rows().map((row) => row.dataset.call)).toEqual(['c-0005', 'c-0001']));
    expect(screen.getByRole('status').textContent).toBe('2 of 5 conversations');
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /^All / }));
    await user.selectOptions(screen.getByRole('combobox', { name: 'When' }), 'week');
    expect(location.history.at(-1)).toContain('when=week');
    expect(location.history.at(-1)).not.toContain('outcome');
    expect(rows()[0]?.dataset.call).toBe('c-0003');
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

  it('PANT-3425 leads with who called and what about, as text, and finds a call by either', async () => {
    const { client } = createFakeClient({
      ...defaultHandlers(),
      'calls.list': () =>
        done(
          { calls: [callRow(1, ENDED, 5), callRow(2, ENDED, 10)] },
          {
            'calls[0].caller_name': { text: '<b>Dana</b>', source: 'party', truncated: false },
            'calls[0].about': { text: 'Wants a quote for the roof', source: 'summary', truncated: false },
          },
        ),
    });
    const { container } = renderScreen(<Calls now={() => NOW} />, { services: fakeServices({ client }) });
    await waitFor(() => expect(rows()).toHaveLength(2));
    expect(rows()[0]?.querySelector('.call-who')?.textContent).toContain('<b>Dana</b>');
    expect(rows()[0]?.querySelector('b')).toBeNull();
    expect(rows()[0]?.querySelector('time')?.textContent).toMatch(/^Today, /);
    expect(rows()[1]?.querySelector('.call-who')?.textContent).toBe('Unknown caller');
    // One mark for the list, not one for each row.
    expect(container.querySelectorAll('.untrusted-mark')).toHaveLength(1);
    const user = userEvent.setup();
    await user.type(screen.getByRole('searchbox', { name: 'Search' }), 'ROOF');
    expect(rows().map((row) => row.dataset.call)).toEqual(['c-0001']);
    await user.type(screen.getByRole('searchbox', { name: 'Search' }), ' zzz');
    expect(screen.getByText('No call matches.')).toBeTruthy();
  });

  it('PANT-3654 shows each kind of missed call as missed, and the Missed filter keeps only those', async () => {
    const MISSED = [
      { ...callRow(1, NOT_REACHED, 5, 20), missed: 'forward_failed' as const },
      { ...callRow(2, { kind: 'ended', why: 'caller_hung_up' }, 10, 3), missed: 'silent' as const },
      { ...callRow(3, { kind: 'ended', why: 'missed' }, 15, 0), missed: 'busy' as const },
      { ...callRow(4, { kind: 'ended', why: 'missed' }, 20, 30), missed: 'unseen' as const },
      callRow(5, FORWARDED, 25, 61),
    ];
    const { client } = createFakeClient({ ...defaultHandlers(), 'calls.list': () => ({ calls: MISSED }) });
    renderScreen(<Calls now={() => NOW} />, { services: fakeServices({ client }), path: '/calls' });

    await waitFor(() => expect(rows()).toHaveLength(5));
    expect(rows().map((row) => row.querySelector('.badge')?.textContent)).toEqual([
      'Missed: put through, nobody answered',
      'Missed: hung up before a word',
      'Missed: line busy',
      'Missed: Cardea could not be reached',
      'Put through to front-desk',
    ]);
    expect(rows().map((row) => row.dataset.missed)).toEqual(['forward_failed', 'silent', 'busy', 'unseen', undefined]);
    expect(rows()[2]?.querySelector('.badge')?.classList.contains('warn')).toBe(true);

    await userEvent.setup().click(screen.getByRole('button', { name: /^Missed / }));
    expect(rows().map((row) => row.dataset.call)).toEqual(['c-0001', 'c-0002', 'c-0003', 'c-0004']);
  });
});
