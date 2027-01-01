// J3.115: a meeting in progress on the live panel: the badge, the platform, the time of how much, the
// panel's own controls, and Leave.
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { StreamEvent } from '../../src/api/events';
import { push, renderPanel, transcript } from '../support/live';
import { actions, clientOf, meeting, meetingState, meetingsServer, sessionStarted } from '../support/meetings';
import { fakeServices } from '../support/render';

const bar = () => screen.getByRole('region', { name: 'Meeting' });

function panel(server: ReturnType<typeof meetingsServer>, now?: () => number) {
  return renderPanel({ services: fakeServices({ client: clientOf(server) }), now });
}

describe('J3.115 a meeting on the live panel', () => {
  it('the meeting is visible and leavable live', async () => {
    const server = meetingsServer([meeting('m-1', -1, { state: 'joining', platform: 'google_meet' })], {
      'm-1': { title: 'Quarterly review' },
    });
    const { services, slug } = { ...panel(server, () => Date.now() + 12 * 60_000), slug: 'front-desk' };

    // Getting in: there is no conversation yet, and it can be stopped.
    push(services, [meetingState('m-1', 'joining'), meetingState('m-1', 'waiting')]);
    expect(bar().textContent).toContain('Waiting to be let in');
    expect(within(bar()).getByRole('button', { name: 'Leave' })).toBeTruthy();
    expect(bar().querySelector('[data-elapsed]')).toBeNull();

    push(services, [meetingState('m-1', 'in_meeting'), sessionStarted('s-1')]);
    await waitFor(() => expect(bar().textContent).toContain('Google Meet'));
    expect(within(bar()).getByText('Meeting').className).toContain('badge');
    expect(bar().textContent).toContain('In the meeting');
    await waitFor(() =>
      expect(bar().querySelector('[data-elapsed]')?.textContent).toMatch(/^1[12]:\d\d of 60 min at most$/),
    );
    expect(bar().textContent).toContain('Quarterly review');
    push(services, [meetingState('m-1', 'in_meeting', { audio: { fallback: 'stt_failed' } })]);
    expect(bar().textContent).toContain('Listening through Meet captions');

    // The panel says that it is a meeting, with the controls of any call.
    expect(screen.getByText('Live meeting')).toBeTruthy();
    expect(screen.getByRole('timer', { name: 'Time in the meeting' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Take over' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Stop recording' })).toBeTruthy();

    push(services, [meetingState('m-1', 'operator_asked')]);
    expect(bar().textContent).toContain('Asking you to come');

    // Pressed twice, sent once.
    const leave = within(bar()).getByRole('button', { name: 'Leave' });
    await act(async () => {
      leave.click();
      leave.click();
    });
    expect(bar().textContent).toContain('Leaving the meeting');
    await waitFor(() => expect(actions(server)).toEqual([{ name: 'meetings.leave', input: { slug, id: 'm-1' } }]));

    push(services, [meetingState('m-1', 'left', { reason: 'operator' })]);
    expect(bar().textContent).toContain('Left the meeting: you had it leave');
    expect(within(bar()).queryByRole('button')).toBeNull();
  });

  it('a panel opened in the middle of a meeting learns of it from the list', async () => {
    const server = meetingsServer([
      meeting('m-9', 60, { state: 'scheduled' }),
      meeting('m-1', -5, { state: 'in_meeting', platform: 'teams' }),
    ]);
    panel(server);
    await waitFor(() => expect(bar().dataset.meeting).toBe('m-1'));
    expect(bar().textContent).toContain('Microsoft Teams');
  });

  it('a leave that was refused says so and can be tried again', async () => {
    const server = meetingsServer([meeting('m-1', -5, { state: 'in_meeting' })]);
    const { services } = panel(server);
    push(services, [meetingState('m-1', 'in_meeting')]);
    server.offline = true;
    await userEvent.click(within(bar()).getByRole('button', { name: 'Leave' }));
    expect(await within(bar()).findByText(/Cardea did not answer/)).toBeTruthy();
    server.offline = false;
    await userEvent.click(within(bar()).getByRole('button', { name: 'I am in it, leave' }));
    await waitFor(() => expect(actions(server)).toHaveLength(1));
    expect(actions(server)[0]?.input).toEqual({ slug: 'front-desk', id: 'm-1', handed_over: true });
  });

  it('a held, a missed and another meeting are not a meeting in progress, and a call is no meeting', async () => {
    const server = meetingsServer([meeting('m-1', 30)]);
    const { services } = panel(server);
    push(services, [
      meetingState('m-1', 'held'),
      meetingState('m-2', 'missed'),
      meetingState('m-3', 'failed'),
      sessionStarted('s-2', 'carrier-speech'),
    ]);
    expect(screen.queryByRole('region', { name: 'Meeting' })).toBeNull();
    expect(screen.getByText('Live call')).toBeTruthy();
    expect(screen.queryByText('Meeting')).toBeNull();
  });
});

it.each(['Admit', 'Deny'])('renders a knock as text and confirms %s for this meeting', async (action) => {
  const server = meetingsServer([meeting('m-1', -1, { state: 'in_meeting' })]);
  const { services } = panel(server);
  const name = '<img src=x>';
  const knock = {
    ...meetingState('m-1', 'in_meeting'),
    type: 'meeting.knock',
    data: { waiting: true },
    untrusted: { name: { text: name, source: 'party' as const, truncated: false } },
  };
  push(services, [meetingState('m-1', 'in_meeting'), knock]);
  expect(await within(bar()).findByText(name)).toBeTruthy();
  expect(bar().querySelector('img')).toBeNull();
  await userEvent.click(within(bar()).getByRole('button', { name: action }));
  const dialog = await screen.findByRole('alertdialog');
  expect(actions(server)).toEqual([]);
  await userEvent.click(within(dialog).getByRole('button', { name: action }));
  await waitFor(() =>
    expect(actions(server)).toMatchObject([
      { name: 'meetings.admit', input: { id: 'm-1', name, deny: action === 'Deny' } },
    ]),
  );
  push(services, [{ ...knock, seq: knock.seq + 5, data: { waiting: false } }]);
  expect(within(bar()).queryByText(name)).toBeNull();
});

it('warns while the others see no picture of it, and stops when they do (PANT-4774)', async () => {
  const server = meetingsServer([meeting('m-1', -1, { state: 'in_meeting', platform: 'google_meet' })]);
  const { services } = panel(server);
  push(services, [meetingState('m-1', 'in_meeting'), meetingState('m-1', 'camera_lost')]);
  expect(within(bar()).getByRole('alert').textContent).toContain('The others cannot see its picture');
  expect(bar().dataset.state).toBe('in_meeting');
  // A move to another room does not bring the picture back by itself.
  push(services, [meetingState('m-1', 'in_room')]);
  expect(within(bar()).getByRole('alert')).toBeTruthy();
  push(services, [meetingState('m-1', 'camera_restored')]);
  expect(within(bar()).queryByRole('alert')).toBeNull();
  // Lost again, then in anew after a dropped connection: the new session tells for itself.
  push(services, [
    meetingState('m-1', 'camera_lost'),
    meetingState('m-1', 'rejoining'),
    meetingState('m-1', 'in_meeting'),
  ]);
  expect(within(bar()).queryByRole('alert')).toBeNull();
});

describe('PANT-2804 a meeting the receptionist cannot hear', () => {
  it('raises a banner on hearing_lost, keeps it over other states, and drops it on hearing_restored', async () => {
    const server = meetingsServer([meeting('m-1', -1, { state: 'in_meeting', platform: 'google_meet' })]);
    const { services } = panel(server);
    push(services, [meetingState('m-1', 'in_meeting')]);
    expect(within(bar()).queryByRole('alert')).toBeNull();

    push(services, [meetingState('m-1', 'hearing_lost', { reason: 'speech_not_captioned' })]);
    const banner = within(bar()).getByRole('alert');
    expect(banner.textContent).toMatch(
      /^Cannot hear the meeting since .*\d\d.*: somebody is speaking but none of their words reach it\. Nothing is being written down\. Take notes yourself, or open the meeting to check its captions and sound\.$/,
    );
    // The state stays what it was: the banner is told on top of it.
    expect(bar().dataset.state).toBe('in_meeting');

    push(services, [meetingState('m-1', 'operator_asked')]);
    expect(bar().textContent).toContain('Asking you to come');
    expect(within(bar()).getByRole('alert')).toBeTruthy();

    push(services, [meetingState('m-1', 'hearing_restored')]);
    expect(within(bar()).queryByRole('alert')).toBeNull();
    expect(bar().textContent).toContain('Asking you to come');

    push(services, [meetingState('m-1', 'hearing_lost', { reason: 'captions_off' })]);
    expect(within(bar()).getByRole('alert').textContent).toContain('the captions are off');
    push(services, [meetingState('m-1', 'changing_room')]);
    expect(within(bar()).queryByRole('alert')).toBeNull();
  });
});

it('shows the silent room fallback and lets the operator confirm without leaving', async () => {
  const server = meetingsServer([meeting('m-1', -1, { state: 'in_meeting' })]);
  const { services } = panel(server);
  push(services, [
    meetingState('m-1', 'in_meeting'),
    sessionStarted('s-1'),
    {
      ...sessionStarted('s-1'),
      type: 'cover.presence',
      data: { meetingId: 'm-1', state: 'present', reason: 'timeout' },
    },
  ]);
  expect(bar().textContent).toContain('Taking notes only');
  await userEvent.click(within(bar()).getByRole('button', { name: 'I am here' }));
  await waitFor(() =>
    expect(actions(server)).toEqual([{ name: 'meetings.here', input: { slug: 'front-desk', id: 'm-1' } }]),
  );
});

it('says it waits for the guest, marks the opening as not said, and tells when the guest is late (PANT-4933)', async () => {
  const server = meetingsServer([meeting('m-1', -1, { state: 'in_meeting', platform: 'google_meet' })]);
  const { services } = panel(server);
  const opening: StreamEvent = {
    seq: 0,
    type: 'reply.spoken',
    sessionId: 's-1',
    at: new Date().toISOString(),
    data: { turn: 0, by: 'model' },
    untrusted: { text: { text: 'Hello, I take the notes today.', source: 'assistant', truncated: false } },
  };
  push(services, [meetingState('m-1', 'in_meeting'), sessionStarted('s-1')]);
  push(services, [{ ...opening, seq: 10_000 }, meetingState('m-1', 'waiting_for_guest')]);
  const waiting = () => bar().querySelector('[data-guest]') as HTMLElement | null;
  expect(waiting()?.dataset.guest).toBe('waiting');
  expect(waiting()?.textContent).toContain('Waiting for the guest');
  const line = () => within(transcript()).getByText('Hello, I take the notes today.').closest('li') as HTMLElement;
  await waitFor(() => expect(line().hasAttribute('data-prepared')).toBe(true));
  expect(line().textContent).toContain('prepared, not said yet');

  // Another state on top keeps the wait; the owner was told that the guest is late.
  push(services, [meetingState('m-1', 'in_room'), meetingState('m-1', 'waiting_for_guest', { reason: 'no_show' })]);
  expect(waiting()?.dataset.guest).toBe('late');

  // The guest came: the banner goes and the opening is a line like any other.
  push(services, [meetingState('m-1', 'guest_arrived')]);
  expect(waiting()).toBeNull();
  await waitFor(() => expect(line().hasAttribute('data-prepared')).toBe(false));
  expect(line().textContent).not.toContain('prepared');

  push(services, [meetingState('m-1', 'left', { reason: 'no_show' })]);
  expect(bar().textContent).toContain('the guest did not come');
});
