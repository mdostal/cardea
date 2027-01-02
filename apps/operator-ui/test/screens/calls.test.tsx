import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import type { CallOutcome, ConversationFilter } from '../../src/api/operations';
import { LiveNowProvider } from '../../src/app/live-now';
import { Calls } from '../../src/screens/Calls';
import { conversations, type Held } from '../support/conversations';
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
  const list = screen.queryByRole('list', { name: 'Conversations' });
  return list ? within(list).queryAllByRole('listitem') : [];
}
const ids = () => rows().map((row) => row.dataset.call);

function shown(held: readonly (Held | (typeof CALLS)[number])[], path = '/calls') {
  const fake = createFakeClient({ ...defaultHandlers(), 'conversations.list': conversations(held) });
  const services = fakeServices({ client: fake.client });
  const asked = () =>
    fake.calls.filter((c) => c.name === 'conversations.list').map((c) => c.input as ConversationFilter);
  return {
    asked,
    ...renderScreen(
      <LiveNowProvider>
        <Calls now={() => NOW} />
      </LiveNowProvider>,
      { services, path },
    ),
  };
}

afterEach(() => window.history.replaceState(null, ''));

describe('UI.62 call list', () => {
  it('list, types and the pinned live call', async () => {
    const { services, asked, location } = shown(CALLS);

    // Newest first, each with how it ended and its length.
    await waitFor(() => expect(ids()).toEqual(['c-0002', 'c-0004', 'c-0001', 'c-0003', 'c-0005']));
    expect(rows().map((row) => row.querySelector('.convo-end')?.textContent)).toEqual([
      'Put through',
      'Put through, not reached',
      'Message left',
      'Answered',
      'Message left',
    ]);
    const first = rows()[0] as HTMLElement;
    expect(first.querySelector('.convo-end')?.classList.contains('ok')).toBe(true);
    expect(first.querySelector('time')?.textContent).toMatch(/^Today .*01:01$/);
    expect(rows()[2]?.querySelector('.convo-end')?.classList.contains('info')).toBe(true);
    expect(rows()[3]?.querySelector('.convo-about')?.textContent).toBe('Ended: limit reached');
    // With one receptionist nobody is named on a row.
    expect(first.querySelector('.handled-by')).toBeNull();
    expect(asked()).toEqual([{ slugs: ['front-desk'], limit: 50 }]);

    // The service narrows by type and by time; the counts are of everything stored.
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Messages 2' }));
    await waitFor(() => expect(ids()).toEqual(['c-0001', 'c-0005']));
    expect(asked().at(-1)).toEqual({ slugs: ['front-desk'], limit: 50, types: ['message'] });
    await user.selectOptions(screen.getByRole('combobox', { name: 'When' }), 'today');
    await waitFor(() => expect(ids()).toEqual(['c-0001']));
    await user.click(screen.getByRole('button', { name: 'All 4' }));
    await waitFor(() => expect(ids()).toEqual(['c-0002', 'c-0004', 'c-0001', 'c-0003']));

    // A call in progress is pinned on top with the accent dot, and opens the live panel.
    push(services, NO_FIT_MESSAGE.slice(0, 3));
    const live = screen.getByRole('list', { name: 'Live now' });
    const pinned = within(live).getByRole('listitem');
    expect(live.compareDocumentPosition(screen.getByRole('list', { name: 'Conversations' })) & 4).toBeTruthy();
    expect(pinned.dataset.live).toBeTruthy();
    expect(pinned.querySelector('.dot')).not.toBeNull();
    expect(pinned.querySelector('.untrusted[data-source="party"]')).not.toBeNull();
    await user.click(within(pinned).getByRole('link', { name: /^Open the live panel/ }));
    expect(location.history.at(-1)).toBe('/live/stub-1?of=front-desk');

    // A row opens its call, and says whose it is.
    await user.click(within(rows()[0] as HTMLElement).getByRole('link'));
    expect(location.history.at(-1)).toBe('/calls/c-0002?of=front-desk');
  });

  it('keeps the filters in the address, and understands one from before (PANT-3612)', async () => {
    const { location } = shown(CALLS, '/calls?outcome=message_taken&sort=longest');
    await waitFor(() => expect(ids()).toEqual(['c-0001', 'c-0005']));
    expect(screen.getByRole('status').textContent).toBe('2 messages');
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /^All / }));
    await user.selectOptions(screen.getByRole('combobox', { name: 'When' }), 'week');
    expect(location.history.at(-1)).toContain('when=week');
    expect(location.history.at(-1)).not.toContain('outcome');
    await waitFor(() => expect(rows()).toHaveLength(5));
  });

  it('load more adds the next page', async () => {
    const { asked } = shown(Array.from({ length: 70 }, (_, i) => callRow(i + 1, ENDED, i + 1)));
    await waitFor(() => expect(rows()).toHaveLength(50));
    expect(screen.getByRole('status').textContent).toBe('70 conversations');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Load more' }));
    await waitFor(() => expect(rows()).toHaveLength(70));
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull();
    expect(asked()).toEqual([
      { slugs: ['front-desk'], limit: 50 },
      { slugs: ['front-desk'], limit: 50, cursor: '50' },
    ]);
  });

  it('PANT-3425 leads with who called and what about, as text, and finds a call by either', async () => {
    const { container, location } = shown([
      { call: callRow(1, ENDED, 5), name: '<b>Dana</b>', about: 'Wants a quote for the roof', number: '+15555550142' },
      { call: { ...callRow(2, ENDED, 10), number_withheld: true } },
      { call: callRow(3, ENDED, 15), listed: 'D EXAMPLE' },
      callRow(4, ENDED, 20),
    ]);
    await waitFor(() => expect(rows()).toHaveLength(4));
    const who = (at: number) => rows()[at]?.querySelector('.convo-name')?.textContent;
    expect(who(0)).toContain('<b>Dana</b>');
    expect(rows()[0]?.querySelector('b')).toBeNull();
    expect(rows()[0]?.querySelector('.convo-number')?.textContent).toBe('+1 555 555 0142');
    expect(who(1)).toBe('Number withheld');
    expect(who(2)).toMatch(/^Listed as .*D EXAMPLE$/);
    expect(who(3)).toBe('Unknown caller');
    // One mark for the list, not one for each row.
    expect(container.querySelectorAll('.untrusted-mark')).toHaveLength(1);
    const user = userEvent.setup();
    const box = screen.getByRole('searchbox', { name: 'Search' });
    await user.type(box, 'ROOF');
    await waitFor(() => expect(ids()).toEqual(['c-0001']));
    expect(location.history.at(-1)).toContain('q=ROOF');
    await user.type(box, ' zzz');
    expect(await screen.findByText('No conversations with these words.')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Clear the filters' }));
    await waitFor(() => expect(rows()).toHaveLength(4));
    expect((box as HTMLInputElement).value).toBe('');
    // A number that is looked for finds its call, and never stands in the address.
    await user.type(box, '555 0142');
    await waitFor(() => expect(ids()).toEqual(['c-0001']));
    expect(location.history.join(' ')).not.toMatch(/0142/);
  });

  it('PANT-3654 shows each kind of missed call as missed, and Missed keeps only those', async () => {
    shown([
      { ...callRow(1, NOT_REACHED, 5, 20), missed: 'forward_failed' as const },
      { ...callRow(2, { kind: 'ended', why: 'caller_hung_up' }, 10, 3), missed: 'silent' as const },
      { ...callRow(3, { kind: 'ended', why: 'missed' }, 15, 0), missed: 'busy' as const },
      { ...callRow(4, { kind: 'ended', why: 'missed' }, 20, 30), missed: 'unseen' as const },
      callRow(5, FORWARDED, 25, 61),
    ]);
    await waitFor(() => expect(rows()).toHaveLength(5));
    expect(rows().map((row) => row.querySelector('.convo-end')?.textContent)).toEqual([
      ...Array(4).fill('Missed'),
      'Put through',
    ]);
    expect(
      rows()
        .slice(0, 4)
        .map((row) => row.querySelector('.convo-about')?.textContent),
    ).toEqual(['Put through, nobody answered', 'Hung up before a word', 'Line busy', 'Cardea could not be reached']);
    expect(rows().map((row) => row.dataset.missed)).toEqual(['forward_failed', 'silent', 'busy', 'unseen', undefined]);
    expect(rows()[2]?.querySelector('.convo-end')?.classList.contains('warn')).toBe(true);

    await userEvent.setup().click(screen.getByRole('button', { name: 'Missed 4' }));
    await waitFor(() => expect(ids()).toEqual(['c-0001', 'c-0002', 'c-0003', 'c-0004']));
  });

  it('PANT-3817 breaks out by type, and leaves the tests out of All', async () => {
    shown([
      { call: callRow(1, ENDED, 5) },
      { call: callRow(2, ENDED, 10), type: 'meeting' },
      { call: callRow(3, ENDED, 15), type: 'test' },
    ]);
    await waitFor(() => expect(ids()).toEqual(['c-0001', 'c-0002']));
    // Nothing was typed, so there is no button for it.
    expect(screen.queryByRole('button', { name: /^Typed/ })).toBeNull();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Tests 1' }));
    await waitFor(() => expect(ids()).toEqual(['c-0003']));
    await user.click(screen.getByRole('button', { name: 'Meetings 1' }));
    await waitFor(() => expect(ids()).toEqual(['c-0002']));
    expect(rows()[0]?.querySelector('.convo-name')?.textContent).toBe('Meeting');
  });

  it('PANT-4926 lists spam and archived ones only under their own buttons', async () => {
    shown([
      { call: callRow(1, ENDED, 5) },
      { call: { ...callRow(2, ENDED, 10), label: 'spam' } },
      { call: { ...callRow(3, ENDED, 15), label: 'real', archived_at: NOW.toISOString() } },
    ]);
    await waitFor(() => expect(ids()).toEqual(['c-0001']));
    expect(screen.getByRole('button', { name: 'All 1' })).toBeTruthy();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Spam 1' }));
    await waitFor(() => expect(ids()).toEqual(['c-0002']));
    await user.click(screen.getByRole('button', { name: 'Archived 1' }));
    await waitFor(() => expect(ids()).toEqual(['c-0003']));
  });

  it('PANT-4926 has no Spam or Archived button when there are none', async () => {
    shown([{ call: callRow(1, ENDED, 5) }]);
    await waitFor(() => expect(ids()).toEqual(['c-0001']));
    expect(screen.queryByRole('button', { name: /^Spam/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Archived/ })).toBeNull();
  });
});
