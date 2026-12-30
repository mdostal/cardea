// PANT-3740: "Start a meeting" on the Meetings screen: no calendar, nobody joins, notes when it stops. Room
// audio waits for how everyone was told; the form's own button is the confirmation. A meeting still running is
// found again after a reload.
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { CAPTURE_NOTICE_LINE, CAPTURE_SOUND_NOTICE_LINE } from '../../../receptionist/src/meetings/capture/types.ts';
import { START_NOTICE_LINE, START_SOUND_NOTICE_LINE } from '../../src/meetings/StartMeeting';
import { actions, meeting, meetingsServer } from '../support/meetings';
import { renderMeetings } from '../support/meetings-screen';
import { SLUG } from '../support/screens';

const form = () => screen.getByRole('form', { name: 'Start a meeting' });

describe('Start a meeting (PANT-3740)', () => {
  it('gives the server’s own line to say', () => {
    expect(START_NOTICE_LINE).toBe(CAPTURE_NOTICE_LINE);
    expect(START_SOUND_NOTICE_LINE).toBe(CAPTURE_SOUND_NOTICE_LINE);
  });

  it('starts only once everyone was told, then listens to the room and the microphone', async () => {
    const server = meetingsServer();
    await renderMeetings(server);
    const start = within(form()).getByRole('button', { name: 'Start' });
    await userEvent.click(start);
    expect(actions(server)).toEqual([]);
    await userEvent.type(within(form()).getByLabelText('Name (optional)'), 'Standup');
    await userEvent.click(within(form()).getByLabelText('I said it aloud'));
    await userEvent.click(start);
    await waitFor(() =>
      expect(actions(server)).toEqual([
        { name: 'meetings.start', input: { slug: SLUG, title: 'Standup' } },
        {
          name: 'meetings.capture.start',
          input: {
            slug: SLUG,
            id: 'm-here',
            tracks: 'room_and_mic',
            notice: 'aloud',
            sound: false,
            confirm: expect.any(String),
          },
        },
      ]),
    );
  });

  it('voice notes need no notice', async () => {
    const server = meetingsServer();
    await renderMeetings(server);
    await userEvent.click(within(form()).getByLabelText(/Only me/));
    await userEvent.click(within(form()).getByRole('button', { name: 'Start' }));
    await waitFor(() =>
      expect(actions(server).at(-1)).toEqual({
        name: 'meetings.capture.start',
        input: { slug: SLUG, id: 'm-here', tracks: 'mic', sound: false, confirm: expect.any(String) },
      }),
    );
  });

  it('a refused start says why, and the next try uses the same meeting', async () => {
    const server = meetingsServer();
    server.refuse('meetings.capture.start', 'This machine has no audio source.');
    await renderMeetings(server);
    await userEvent.click(within(form()).getByLabelText(/Only me/));
    await userEvent.click(within(form()).getByRole('button', { name: 'Start' }));
    expect(await within(form()).findByText(/no audio source/)).toBeTruthy();
    await userEvent.click(within(form()).getByRole('button', { name: 'Start' }));
    await waitFor(() => expect(actions(server).filter(({ name }) => name === 'meetings.start')).toHaveLength(1));
  });

  it('a meeting still running is offered instead of the form', async () => {
    const row = meeting('m-here', -5, { origin: 'operator', state: 'ended', reason: 'started_here', way_in: 'none' });
    const server = meetingsServer([row]);
    server.captures['m-here'] = { tracks: 'mic', capturing: true, objected: null, heard: [] };
    await renderMeetings(server);
    const link = await screen.findByRole('link', { name: 'Open it' });
    expect(link.getAttribute('href')).toBe('/meetings/m-here/notes');
    expect(screen.queryByRole('form', { name: 'Start a meeting' })).toBeNull();
  });
});
