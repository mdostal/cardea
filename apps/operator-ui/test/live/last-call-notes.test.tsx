// PANT-3400: the notes and action items of the last call reach the operator on the first page, the
// Live screen while it is quiet, as marked text with a link to the call.
import { screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { createFakeClient, defaultHandlers } from '../support/fake-client';
import { renderPanel } from '../support/live';
import { callRow, done, FORWARDED } from '../support/records';
import { fakeServices } from '../support/render';

const summary = (text: string) => ({ text, source: 'summary' as const, truncated: false });

describe('PANT-3400 notes of the last call on Live', () => {
  it('shows the last call notes under Quiet with a link to the call', async () => {
    const row = callRow(3, FORWARDED, 5);
    const asked: string[] = [];
    const { client } = createFakeClient({
      ...defaultHandlers(),
      'calls.list': () => ({ calls: [row] }),
      'calls.notes': (input: { id: string }) => {
        asked.push(input.id);
        return done(
          { state: 'written', topics: [], actions: [{ owner: 'operator', owner_name: null, kind: 'request' }] },
          { 'actions[0].text': summary('Send the notes after every call.') },
        );
      },
    } as never);
    renderPanel({ services: fakeServices({ client }) });
    const notes = await screen.findByRole('region', { name: 'Call notes' });
    expect(within(notes).getByRole('heading', { name: 'Notes of the last call' })).toBeTruthy();
    const item = within(within(notes).getByRole('list', { name: 'Action items' })).getByRole('listitem');
    expect(item.textContent).toContain('Asked for:');
    expect(item.textContent).toContain('Send the notes after every call.');
    expect(asked).toEqual([row.id]);
    expect(screen.getByRole('link', { name: 'Open the last call' }).getAttribute('href')).toContain(`/calls/${row.id}`);
  });

  it('shows no notes when there was no call', async () => {
    const { client } = createFakeClient({ ...defaultHandlers(), 'calls.list': () => ({ calls: [] }) });
    renderPanel({ services: fakeServices({ client }) });
    expect(await screen.findByText('No call in progress.')).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Call notes' })).toBeNull();
  });
});
