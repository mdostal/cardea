// PANT-2762 (D97): local capture from a meeting's details. Room audio needs the notice and then the
// confirmation; voice notes need only the confirmation. A stop for an objection leaves voice notes only.
// What was said is shown as marked text, never as markup.
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { actions, HOSTILE, meeting, meetingsServer, NOTICE_LINE } from '../support/meetings';
import { card, pressed, renderMeetings } from '../support/meetings-screen';
import { SLUG } from '../support/screens';

const panel = async (id: string) => {
  await userEvent.click(pressed(id, 'Details'));
  return within(card(id)).findByRole('region', { name: 'Local capture' });
};

const confirmIt = async (expected: RegExp) => {
  const sheet = await screen.findByRole('alertdialog', { name: 'Confirm' });
  expect(sheet.querySelector('.dialog-text')?.textContent).toMatch(expected);
  await userEvent.click(within(sheet).getByRole('button', { name: 'Confirm' }));
};

describe('local capture from the Meetings screen (PANT-2762)', () => {
  it('room audio waits for the notice, then the confirmation; stop for an objection leaves voice notes', async () => {
    const server = meetingsServer([meeting('m-1', 10, { state: 'scheduled', reason: 'operator' })]);
    await renderMeetings(server);
    const region = await panel('m-1');
    expect(await within(region).findByText(NOTICE_LINE)).toBeTruthy();

    const capture = within(region).getByRole('button', { name: 'Capture this meeting' });
    expect((capture as HTMLButtonElement).disabled).toBe(true);
    await userEvent.click(within(region).getByLabelText('I posted it in the meeting chat'));
    await userEvent.click(capture);
    await confirmIt(/You have told everyone in the meeting\.$/);
    await waitFor(() =>
      expect(actions(server)).toEqual([
        {
          name: 'meetings.capture.start',
          input: { slug: SLUG, id: 'm-1', tracks: 'room_and_mic', notice: 'chat', confirm: expect.any(String) },
        },
      ]),
    );

    expect(await within(region).findByText(/being heard from this machine/)).toBeTruthy();
    await userEvent.click(within(region).getByRole('button', { name: 'Someone objected: stop' }));
    await waitFor(() =>
      expect(actions(server).at(-1)).toEqual({
        name: 'meetings.capture.stop',
        input: { slug: SLUG, id: 'm-1', reason: 'objection' },
      }),
    );
    expect(await within(region).findByText(/Someone objected/)).toBeTruthy();
    expect(within(region).queryByRole('button', { name: 'Capture this meeting' })).toBeNull();
    expect(within(region).getByRole('button', { name: 'Voice notes only' })).toBeTruthy();
  });

  it('voice notes open the microphone only, with no notice', async () => {
    const server = meetingsServer([meeting('m-1', 10, { state: 'scheduled', reason: 'operator' })]);
    await renderMeetings(server);
    const region = await panel('m-1');
    await userEvent.click(await within(region).findByRole('button', { name: 'Voice notes only' }));
    await confirmIt(/microphone only/);
    await waitFor(() =>
      expect(actions(server)).toEqual([
        {
          name: 'meetings.capture.start',
          input: { slug: SLUG, id: 'm-1', tracks: 'mic', confirm: expect.any(String) },
        },
      ]),
    );
  });

  it('not confirmed: nothing is started', async () => {
    const server = meetingsServer([meeting('m-1', 10, { state: 'scheduled', reason: 'operator' })]);
    await renderMeetings(server);
    const region = await panel('m-1');
    await userEvent.click(await within(region).findByRole('button', { name: 'Voice notes only' }));
    const sheet = await screen.findByRole('alertdialog', { name: 'Confirm' });
    await userEvent.click(within(sheet).getByRole('button', { name: 'Cancel' }));
    expect(actions(server)).toEqual([]);
    expect(within(region).queryByRole('status')).toBeNull();
  });

  it('what was heard is marked text: the operator, someone unknown, and a named participant', async () => {
    const server = meetingsServer([meeting('m-1', -5, { state: 'ended', reason: 'outcome' })]);
    server.captures['m-1'] = {
      tracks: 'room_and_mic',
      capturing: false,
      objected: null,
      heard: [
        { speaker: 'unknown', text: HOSTILE.title },
        { speaker: 'operator', text: 'Note to self.' },
        { speaker: 'named', name: HOSTILE.organiser, text: 'Thanks.' },
      ],
    };
    await renderMeetings(server);
    const region = await panel('m-1');
    const items = await waitFor(() => {
      const found = region.querySelectorAll('li[data-speaker]');
      expect(found).toHaveLength(3);
      return [...found] as HTMLElement[];
    });
    expect(items.map((li) => li.dataset.speaker)).toEqual(['unknown', 'operator', 'named']);
    expect(items[0]?.textContent).toContain('Someone in the meeting');
    expect(items[1]?.textContent).toContain('You');
    expect(region.textContent).toContain(HOSTILE.title);
    expect(region.textContent).toContain(HOSTILE.organiser);
    expect(region.querySelector('img, script, a')).toBeNull();
    for (const shown of region.querySelectorAll('.untrusted')) expect(shown.querySelector('.tag')).not.toBeNull();
  });
});
