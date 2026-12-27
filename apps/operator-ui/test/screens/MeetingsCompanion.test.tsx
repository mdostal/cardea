// s18-sit-in: the internal assistant on a Meetings card, and on the live panel. Switching it on confirms and
// calls `meetings.companion`; the series box sets the rule for the series. Live, sitting in is a state and
// stopping listening is told on top of it, with the reason, for the rest of the meeting.
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { push, renderPanel } from '../support/live';
import { actions, clientOf, meeting, meetingState, meetingsServer } from '../support/meetings';
import { card, renderMeetings } from '../support/meetings-screen';
import { fakeServices } from '../support/render';
import { SLUG } from '../support/screens';

const picker = (id: string) => within(card(id)).findByLabelText('Your assistant in this meeting');

/** Answers the confirmation sheet; returns the operation's exact text it showed. */
async function answer(go: 'Keep it in' | 'Cancel') {
  const sheet = await screen.findByRole('alertdialog', { name: 'Have your assistant stay in with you?' });
  const text = sheet.querySelector('.dialog-text')?.textContent ?? '';
  fireEvent.click(within(sheet).getByRole('button', { name: go }));
  return text;
}

describe('the internal assistant on a meeting card (s18-sit-in)', () => {
  it('is off by default; switching it on calls the operation and shows on the card', async () => {
    const server = meetingsServer([meeting('m-1', 90)]);
    await renderMeetings(server);
    expect(
      await within(card('m-1')).findByText(/leaves when you are in it \(off unless you switch it on\)/),
    ).toBeTruthy();

    fireEvent.change(await picker('m-1'), { target: { value: 'on' } });
    const confirm = await answer('Keep it in');
    expect(confirm).toContain('stay in meeting m-1 with you');
    expect(
      await within(card('m-1')).findByText(/stays in with you, announced and listening only \(for this meeting\)/),
    ).toBeTruthy();
    expect(actions(server)).toEqual([
      { name: 'meetings.companion', input: { slug: SLUG, id: 'm-1', companion: 'on', confirm } },
    ]);
    expect(server.companions['m-1']).toBe('on');
  });

  it('the series box asks for the series rule', async () => {
    const server = meetingsServer([meeting('m-1', 90)]);
    await renderMeetings(server);
    fireEvent.click(await within(card('m-1')).findByLabelText('For every meeting of the series'));
    fireEvent.change(await picker('m-1'), { target: { value: 'on' } });
    const confirm = await answer('Keep it in');
    expect(confirm).toContain('every meeting of the series of m-1');
    await waitFor(() =>
      expect(actions(server)).toEqual([
        { name: 'meetings.companion', input: { slug: SLUG, id: 'm-1', companion: 'on', series: true, confirm } },
      ]),
    );
  });

  it('declining the confirmation changes nothing', async () => {
    const server = meetingsServer([meeting('m-1', 90)]);
    await renderMeetings(server);
    fireEvent.change(await picker('m-1'), { target: { value: 'on' } });
    await answer('Cancel');
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(actions(server)).toEqual([]);
    expect(within(card('m-1')).getByText(/leaves when you are in it/)).toBeTruthy();
    expect(within(card('m-1')).queryByRole('status')?.textContent ?? '').not.toMatch(/did not work/);
  });

  it('is not on a meeting that is over', async () => {
    const server = meetingsServer([meeting('m-1', -90, { state: 'ended' })]);
    await renderMeetings(server);
    expect(within(card('m-1')).queryByLabelText('Your assistant in this meeting')).toBeNull();
  });
});

const bar = () => screen.getByRole('region', { name: 'Meeting' });

describe('the internal assistant on the live panel (s18-sit-in)', () => {
  it('shows sitting in, and why it stopped listening, for the rest of the meeting', async () => {
    const server = meetingsServer([meeting('m-1', -1, { state: 'in_meeting' })]);
    const { services } = renderPanel({ services: fakeServices({ client: clientOf(server) }) });
    push(services, [meetingState('m-1', 'in_meeting'), meetingState('m-1', 'sitting_in')]);
    expect(bar().dataset.state).toBe('sitting_in');
    expect(bar().textContent).toContain('Your assistant is sitting in, listening only');
    expect(bar().querySelector('[data-listening]')).toBeNull();

    push(services, [meetingState('m-1', 'listening_stopped', { reason: 'stop_recording' })]);
    expect(bar().dataset.state).toBe('sitting_in');
    expect(bar().querySelector('[data-listening="stopped"]')?.textContent).toBe(
      'Your assistant stopped listening: somebody asked it to stop recording. It hears nothing more in this meeting.',
    );

    push(services, [meetingState('m-1', 'left', { reason: 'asked_to_leave' })]);
    expect(bar().querySelector('[data-listening]')).toBeNull();
  });
});
