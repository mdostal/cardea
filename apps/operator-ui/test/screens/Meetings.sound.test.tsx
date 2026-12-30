// PANT-4250 (s42-sound): the Meetings page asks whether the sound of meetings is kept, until somebody answers; the
// answer waits for approval, and the line to say before a local capture says what is really kept.
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { START_NOTICE_LINE, START_SOUND_NOTICE_LINE } from '../../src/meetings/StartMeeting';
import { actions, meetingsServer } from '../support/meetings';
import { renderMeetings } from '../support/meetings-screen';

const serverWith = (value: string | boolean) => {
  const server = meetingsServer();
  server.settings = [{ setting: 'meetings.record_audio', value }];
  return server;
};
const start = () => screen.getByRole('form', { name: 'Start a meeting' });

describe('the sound of meetings on the Meetings page (PANT-4250)', () => {
  it('asks while nobody has answered, with neither answer chosen; until then no sound is kept', async () => {
    await renderMeetings(serverWith('not chosen'));
    const asks = await screen.findByRole('region', { name: 'Keep the sound of meetings' });
    expect(
      within(asks)
        .getAllByRole('radio')
        .map((one) => (one as HTMLInputElement).checked),
    ).toEqual([false, false]);
    expect(within(asks).queryByRole('button')).toBeNull();
    expect(within(start()).getByText(START_NOTICE_LINE)).toBeTruthy();
    await userEvent.click(within(asks).getByLabelText(/Keep the sound/));
    expect(within(asks).getByRole('button', { name: 'Ask for approval' })).toBeTruthy();
  });

  it('is one line once it is answered, and the line to say speaks of the sound', async () => {
    const server = serverWith(true);
    await renderMeetings(server);
    expect(await screen.findByText('The sound of meetings is kept')).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Keep the sound of meetings' })).toBeNull();
    expect(within(start()).getByText(START_SOUND_NOTICE_LINE)).toBeTruthy();
    await userEvent.click(within(start()).getByLabelText('I said it aloud'));
    await userEvent.click(within(start()).getByRole('button', { name: 'Start' }));
    await waitFor(() => expect(actions(server).at(-1)?.input).toMatchObject({ notice: 'aloud', sound: true }));
  });

  it('answered with no: it says so and does not ask again', async () => {
    await renderMeetings(serverWith(false));
    expect(await screen.findByText('The sound of meetings is not kept')).toBeTruthy();
    expect(within(start()).getByText('The sound is not kept.', { exact: false })).toBeTruthy();
  });
});
