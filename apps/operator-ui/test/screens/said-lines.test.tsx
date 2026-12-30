// PANT-4255 (s42-find): the search box of Conversations also finds what was said, and a line opens its conversation there.
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { OperationError } from '../../src/api/client';
import type { SaidLine, Untrusted } from '../../src/api/operations';
import { LiveNowProvider } from '../../src/app/live-now';
import { Transcript } from '../../src/components/Transcript';
import { Calls } from '../../src/screens/Calls';
import { conversations } from '../support/conversations';
import { createFakeClient, defaultHandlers, type Handler } from '../support/fake-client';
import { callRow, ENDED, NOW } from '../support/records';
import { fakeServices } from '../support/render';
import { renderScreen } from '../support/screens';

const line = (n: number, more: Partial<SaidLine> = {}): SaidLine => ({
  receptionist: 'front-desk',
  conversation: `c-${n}`,
  type: 'meeting',
  started_at: NOW.toISOString(),
  meeting_id: null,
  kind: 'said',
  line: n,
  at_ms: 65_000,
  role: 'party',
  ...more,
});
const words = (text: string) => ({ text, source: 'party' as const, truncated: false });

function shown(search: Handler<'conversations.search'>, path = '/calls') {
  const fake = createFakeClient({
    ...defaultHandlers(),
    'conversations.list': conversations([{ call: callRow(1, ENDED, 30, 95), about: 'A parcel.' }]),
    'conversations.search': search,
  });
  const asked = () => fake.calls.filter((c) => c.name === 'conversations.search').map((c) => c.input);
  return {
    asked,
    ...renderScreen(
      <LiveNowProvider>
        <Calls now={() => NOW} />
      </LiveNowProvider>,
      { services: fakeServices({ client: fake.client }), path },
    ),
  };
}
const list = () => screen.findByRole('list', { name: 'What was said' });

afterEach(() => window.history.replaceState(null, ''));

describe('what was said, from the search box', () => {
  it('shows the line, who said it and when, and opens the conversation at it', async () => {
    const untrusted: Untrusted = {
      'lines[0].text': words('The <b>zeppelin</b> is late'),
      'lines[0].speaker': words('Guest Two'),
      'lines[0].meeting_title': words('Roof planning'),
      'lines[1].text': words('Order the zeppelin'),
    };
    const { asked, location } = shown((input) => ({
      kind: 'done',
      data: {
        lines: input.cursor ? [line(9)] : [line(3), line(4, { kind: 'action', line: null, at_ms: null, role: null })],
        found: 3,
        conversations: 2,
        waiting: 1,
        next: input.cursor ? null : 'more',
        not_read: [],
      },
      untrusted: input.cursor ? { 'lines[0].text': words('A third zeppelin') } : untrusted,
    }));
    const user = userEvent.setup();
    expect(asked()).toEqual([]);
    await user.type(await screen.findByRole('searchbox'), 'zeppelin');
    const rows = within(await list()).getAllByRole('listitem');
    expect(asked()).toEqual([{ slugs: ['front-desk'], words: 'zeppelin', limit: 5 }]);
    // Drawn as text, never as markup.
    expect(rows[0]?.textContent).toContain('The <b>zeppelin</b> is late');
    expect(rows[0]?.textContent).toContain('Guest Two');
    expect(rows[0]?.textContent).toContain('Roof planning');
    expect(rows[0]?.textContent).toContain('at 01:05');
    expect(rows[1]?.textContent).toContain('Action item');
    expect(screen.getByText(/^3 lines in 2 conversations\. 1 conversation is still being made ready/)).toBeTruthy();
    // No name or subject has the word, and the page does not say that nothing was found.
    expect(screen.getByText(/No name, number or subject has these words/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Clear the filters' })).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Show more lines' }));
    await waitFor(async () => expect(within(await list()).getAllByRole('listitem')).toHaveLength(3));
    expect(asked().at(-1)).toMatchObject({ cursor: 'more', limit: 50 });

    await user.click(within(rows[0] as HTMLElement).getByRole('link'));
    expect(location.history.at(-1)).toBe('/calls/c-3?of=front-desk&at=3');
  });

  it('a device that may not read transcripts sees the list only; a failure says so', async () => {
    const forbidden = shown(() => {
      throw new OperationError('forbidden', 'no', 403);
    }, '/calls?q=parcel');
    await waitFor(() => expect(forbidden.asked()).toHaveLength(1));
    await screen.findByRole('list', { name: 'Conversations' });
    expect(screen.queryByText('What was said')).toBeNull();
    expect(screen.queryByText('What was said could not be searched.')).toBeNull();
    forbidden.unmount();
    shown(() => {
      throw new Error('away');
    }, '/calls?q=parcel');
    expect(await screen.findByText('What was said could not be searched.')).toBeTruthy();
  });

  it('the transcript marks the line and brings it into view', () => {
    const into = vi.fn();
    Element.prototype.scrollIntoView = into;
    const events = [1, 2].map((seq) => ({
      seq,
      type: 'turn.heard',
      sessionId: 'c-1',
      at: '',
      data: {},
      untrusted: { text: words(`line ${seq}`) },
    }));
    renderScreen(<Transcript events={events} found={2} />, { services: fakeServices({}) });
    expect(into).toHaveBeenCalledTimes(1);
    const marked = document.querySelectorAll('li.found');
    expect(marked).toHaveLength(1);
    expect(marked[0]?.textContent).toContain('The line you searched for. ');
    expect(marked[0]?.textContent).toContain('line 2');
  });
});
