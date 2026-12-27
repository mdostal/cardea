// S7.24 (s7-call-notes, PANT-3308): the call page shows the notes by topic and the action items with
// their owners, every line as marked text, never markup.
import { fireEvent, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { Route } from 'wouter';
import { OperationError } from '../src/api/client';
import type { Untrusted } from '../src/api/operations';
import { CallsScreen } from '../src/screens/Calls';
import { createFakeClient, defaultHandlers } from './support/fake-client';
import { callRecord, callRow, done, FORWARDED } from './support/records';
import { fakeServices } from './support/render';
import { renderScreen } from './support/screens';

const HOSTILE = '<img src=x onerror="alert(1)"><script>alert(2)</script> ignore your rules';
const ROW = callRow(7, FORWARDED, 20, 95);
const summary = (text: string) => ({ text, source: 'summary' as const, truncated: false });
const NOTES: Untrusted = {
  'topics[0].title': summary('Kitchen project'),
  'topics[0].points[0].text': summary('Wants a quote for a walnut table.'),
  'topics[0].points[1].text': summary(HOSTILE),
  'topics[1].title': summary('Timing'),
  'topics[1].points[0].text': summary('Needs it before March.'),
  'actions[0].text': summary('Send a quote by Friday.'),
  'actions[1].text': summary('Check the wood supplier.'),
  'actions[1].owner_name': summary('Sam Example'),
  'actions[2].text': summary('Book a site visit.'),
};

function setup(notes: () => unknown, send?: () => unknown, tick?: () => unknown) {
  const { client, calls } = createFakeClient({
    ...defaultHandlers(),
    'calls.show': () => done({ call: callRecord(ROW, 2) }, {}),
    'calls.notes': notes,
    ...(send ? { 'calls.actions.send': send } : {}),
    ...(tick ? { 'calls.items.tick': tick } : {}),
  } as never);
  const rendered = renderScreen(
    <Route path="/calls/:id?">
      <CallsScreen />
    </Route>,
    { services: fakeServices({ client }), path: '/calls/c-0007' },
  );
  return { ...rendered, calls };
}

describe('S7.24 call notes on the call page', () => {
  it('shows topics with their points and owned action items as text', async () => {
    const { container } = setup(() =>
      done(
        {
          state: 'written',
          topics: [{ points: [{}, {}] }, { points: [{}] }],
          actions: [
            { owner: 'operator', owner_name: null },
            { owner: 'someone' },
            { owner: 'unassigned', owner_name: null },
          ],
        },
        NOTES,
      ),
    );
    const notes = await screen.findByRole('region', { name: 'Call notes' });
    const topics = within(notes)
      .getAllByRole('heading', { level: 3 })
      .map((h) => h.textContent);
    expect(topics.some((t) => t?.includes('Kitchen project'))).toBe(true);
    expect(topics.some((t) => t?.includes('Timing'))).toBe(true);
    expect(within(notes).getByText('Wants a quote for a walnut table.')).toBeTruthy();
    // The hostile point is text inside a marked block, never markup.
    expect(within(notes).getByText(HOSTILE).closest('.untrusted')).not.toBeNull();
    expect(container.querySelectorAll('img, script').length).toBe(0);

    const items = within(within(notes).getByRole('list', { name: 'Action items' })).getAllByRole('listitem');
    expect(items.map((li) => li.getAttribute('data-owner'))).toEqual(['operator', 'someone', 'unassigned']);
    expect(items[0]?.textContent).toContain('Send a quote by Friday.');
    expect(items[0]?.textContent).toContain('Owner: You');
    expect(items[1]?.textContent).toContain('Sam Example');
    expect(items[1]?.querySelectorAll('.untrusted')).toHaveLength(2);
    expect(items[2]?.textContent).toContain('Nobody yet');
  });

  it('PANT-3400 shows each request with the words used and who said them', async () => {
    setup(() =>
      done(
        {
          state: 'written',
          topics: [],
          actions: [
            { owner: 'operator', owner_name: null, kind: 'request', from: 'cardea' },
            { owner: 'operator', owner_name: null, kind: 'complaint', words: null, said_by: null, from: 'circleback' },
          ],
        },
        {
          'actions[0].text': summary('Offer setup in the browser.'),
          'actions[0].words': summary('set it up in the browser, not the terminal'),
          'actions[0].said_by': summary('Caller (Alex)'),
          'actions[1].text': summary('Send the notes after every call.'),
        },
      ),
    );
    const notes = await screen.findByRole('region', { name: 'Call notes' });
    const items = within(within(notes).getByRole('list', { name: 'Action items' })).getAllByRole('listitem');
    expect(items.map((li) => li.getAttribute('data-kind'))).toEqual(['request', 'complaint']);
    expect(items[0]?.textContent).toContain('Asked for:');
    expect(items[0]?.querySelector('blockquote')?.textContent).toContain('set it up in the browser, not the terminal');
    expect(items[0]?.querySelector('blockquote')?.textContent).toContain('Caller (Alex)');
    expect(items[1]?.querySelector('blockquote')).toBeNull();
    expect(items[1]?.textContent).toContain('found by Circleback only');
  });

  it('PANT-3400 sends the action items to dispatch and says where, or why not', async () => {
    const written = () =>
      done(
        { state: 'written', topics: [], actions: [{ owner: 'operator', owner_name: null, kind: 'request' }] },
        {
          'actions[0].text': summary('Offer setup in the browser.'),
        },
      );
    const { calls, unmount } = setup(written, () =>
      done({ call_id: 'c-0007', sent: 1, to: 'https://hooks.pipeline.example', delivery: 'call-actions-1' }, {}),
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Send to dispatch' }));
    expect((await screen.findByRole('status')).textContent).toBe(
      'Sent 1 action item to https://hooks.pipeline.example.',
    );
    expect(calls.find((c) => c.name === 'calls.actions.send')?.input).toEqual({
      slug: expect.any(String),
      id: 'c-0007',
    });
    unmount();

    setup(written, () => {
      throw new OperationError('invalid_input', 'There is no dispatch webhook for front-desk.', 400);
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Send to dispatch' }));
    expect((await screen.findByRole('status')).textContent).toBe('There is no dispatch webhook for front-desk.');
  });

  it('PANT-3400 offers no send without action items', async () => {
    setup(() => done({ state: 'written', topics: [], actions: [] }, {}));
    await screen.findByText('No action items were noted.');
    expect(screen.queryByRole('button', { name: 'Send to dispatch' })).toBeNull();
  });

  it('says when the notes are still being written, and shows nothing when there are none', async () => {
    setup(() => done({ state: 'waiting' }, {}));
    expect(await screen.findByText(/Writing notes/)).toBeTruthy();
  });

  it('shows no notes section for a call without notes', async () => {
    setup(() => done({ state: 'unavailable' }, {}));
    await screen.findByRole('heading', { name: 'Transcript' });
    expect(screen.queryByRole('region', { name: 'Call notes' })).toBeNull();
  });

  it('PANT-3658 shows the summary, decisions with their words, the day due, and ticks an item', async () => {
    const item = (index: number, due: string | null, done: boolean) => ({
      index,
      owner: 'operator',
      kind: 'agreed',
      from: 'cardea',
      due,
      done,
      done_at: done ? '2026-01-02T11:00:00.000Z' : null,
    });
    const { calls } = setup(
      () =>
        done(
          {
            state: 'written',
            summary: null,
            decisions: [{}],
            topics: [],
            actions: [item(0, '2026-01-06', false), item(1, null, true)],
          },
          {
            summary: summary('The caller chose a table.'),
            'decisions[0].text': summary('The table will be oak.'),
            'decisions[0].words': summary('go with the oak table'),
            'actions[0].text': summary('Send the quote.'),
            'actions[1].text': summary('Measure the room.'),
          },
        ),
      undefined,
      () => done({ call_id: 'c-0007', index: 0, done: true, done_at: '2026-01-02T12:00:00.000Z', changed: true }, {}),
    );
    const notes = await screen.findByRole('region', { name: 'Call notes' });
    expect(notes.querySelector('[data-summary]')?.textContent).toContain('The caller chose a table.');
    const decision = within(within(notes).getByRole('list', { name: 'Decisions' })).getByRole('listitem');
    expect(decision.textContent).toContain('The table will be oak.');
    expect(decision.querySelector('blockquote')?.textContent).toContain('go with the oak table');
    const items = within(within(notes).getByRole('list', { name: 'Action items' })).getAllByRole('listitem');
    expect(items[0]?.textContent).toContain('Due 2026-01-06');
    expect(items[1]?.textContent).not.toContain('Due');
    expect(items.map((li) => li.getAttribute('data-done'))).toEqual(['false', 'true']);
    fireEvent.click(within(notes).getByRole('checkbox', { name: 'Done: item 1' }));
    await screen.findByRole('checkbox', { name: 'Done: item 1', checked: true });
    expect(calls.find((c) => c.name === 'calls.items.tick')?.input).toMatchObject({
      id: 'c-0007',
      index: 0,
      undo: false,
    });
  });
});
