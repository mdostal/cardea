// S19.06: cover for me on a Meetings card. Picking cover for a meeting shows on its card and calls
// `meetings.cover`; on a role that only takes notes the server refuses it and the card says why.
import { fireEvent, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { actions, meeting, meetingsServer } from '../support/meetings';
import { card, renderMeetings } from '../support/meetings-screen';
import { SLUG } from '../support/screens';

const picker = (id: string) => within(card(id)).findByLabelText('When you are late');

describe('cover for me on a meeting (S19.06)', () => {
  it('picking cover shows on the card and calls the operation', async () => {
    const server = meetingsServer([meeting('m-1', 90)]);
    server.cover = { mode: 'cover', after_minutes: 5, operator_names: [] };
    server.covers['m-1'] = { mode: 'notes' };
    await renderMeetings(server);
    expect(await within(card('m-1')).findByText(/takes notes only \(for this meeting\)/)).toBeTruthy();

    fireEvent.change(await picker('m-1'), { target: { value: 'cover' } });
    expect(
      await within(card('m-1')).findByText('If you are 5 minutes late, it covers for you (for this meeting).'),
    ).toBeTruthy();
    expect(((await picker('m-1')) as HTMLSelectElement).value).toBe('cover');
    expect(actions(server)).toEqual([{ name: 'meetings.cover', input: { slug: SLUG, id: 'm-1', mode: 'cover' } }]);
    expect(server.covers['m-1']).toEqual({ mode: 'cover' });
  });

  it('on a role that only takes notes, cover is refused with the reason and notes stays', async () => {
    const server = meetingsServer([meeting('m-1', 90)]);
    await renderMeetings(server);
    expect(await within(card('m-1')).findByText(/takes notes only \(as the receptionist is set\)/)).toBeTruthy();

    fireEvent.change(await picker('m-1'), { target: { value: 'cover' } });
    expect(await within(card('m-1')).findByText(/This role only takes notes when you are late/)).toBeTruthy();
    expect(card('m-1').textContent).toContain('it takes notes only');
    expect(server.covers['m-1']).toBeUndefined();

    fireEvent.change(await picker('m-1'), { target: { value: 'notes' } });
    await waitFor(() => expect(server.covers['m-1']).toEqual({ mode: 'notes' }));
    expect(await within(card('m-1')).findByText(/takes notes only \(for this meeting\)/)).toBeTruthy();
  });

  it('is not on a meeting that is over', async () => {
    const server = meetingsServer([meeting('m-1', -90, { state: 'ended' })]);
    await renderMeetings(server);
    expect(within(card('m-1')).queryByLabelText('When you are late')).toBeNull();
  });
});
