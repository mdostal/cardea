// J3.111: every state in its section, in plain words, and the screen's own states.
import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { meeting, meetingState, meetingsServer } from '../support/meetings';
import { card, renderMeetings, rowsOf } from '../support/meetings-screen';

describe('J3.111 the Meetings screen', () => {
  it('lists meetings by state', async () => {
    const server = meetingsServer(
      [
        meeting('m-later', 600, { state: 'scheduled', reason: 'trusted_organiser', platform: 'teams' }),
        meeting('m-held-2', 300, { reason: 'daily_cap', platform: 'webex', way_in: 'both' }),
        meeting('m-soon', 120, { state: 'scheduled', reason: 'operator', way_in: 'dial_in', can_take_last_call: true }),
        meeting('m-held-1', 25, { reason: 'unknown_organiser', platform: 'google_meet' }),
        meeting('m-in', -5, { state: 'in_meeting', joiner: 'channel.meet-browser' }),
        meeting('m-join', -1, { state: 'joining', joiner: 'channel.phone-twilio', way_in: 'dial_in' }),
        meeting('m-missed-on', -10, { state: 'missed', reason: 'unknown_organiser', way_in: 'none' }),
        meeting('m-ended', -100, { state: 'ended', reason: 'outcome', joiner: 'channel.meet-hosted' }),
        meeting('m-missed', -200, { state: 'missed', reason: 'too_late', way_in: 'none' }),
        meeting('m-cancelled', -300, { state: 'cancelled', reason: 'cancelled', way_in: 'none' }),
        meeting('m-skipped', -400, { state: 'skipped', reason: 'no_way_in', way_in: 'none', platform: 'unknown' }),
        meeting('m-declined', -500, { state: 'declined', reason: 'operator', way_in: 'none' }),
        meeting('m-failed', -600, { state: 'failed', reason: 'locked', way_in: 'none', origin: 'operator' }),
      ],
      { 'm-held-1': { title: 'Quarterly review', organiser: 'host@example.com' } },
    );
    const { push } = await renderMeetings(server);

    // Coming (held, now, upcoming) and past, each a group of its own (PANT-3659).
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual([
      'Start a meeting',
      'Coming',
      'On your calendars',
      'Past 7',
      'Join a meeting',
      'Import a meeting chat',
    ]);
    expect(screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent)).toEqual([
      'Held 2',
      'Now 2',
      'Upcoming 2',
      'Take notes in my meetings',
    ]);
    // The next one first; of what is over, the latest first.
    expect(rowsOf('Held')).toEqual(['m-held-1', 'm-held-2']);
    expect(rowsOf('Now')).toEqual(['m-in', 'm-join']);
    expect(rowsOf('Upcoming')).toEqual(['m-soon', 'm-later']);
    expect(rowsOf('Past')).toEqual([
      'm-missed-on',
      'm-ended',
      'm-missed',
      'm-cancelled',
      'm-skipped',
      'm-declined',
      'm-failed',
    ]);

    // Start, platform, way in, state and reason in words; no code of the server as it is.
    for (const [id, words] of Object.entries({
      'm-held-1': ['Google Meet', 'by link', 'Waiting for you: the organiser is not on your list', '25 min left'],
      'm-held-2': ['Webex', 'by link or by dialling in', 'the day already has as many meetings as it may join'],
      'm-in': ['Zoom', 'by link (browser)', 'In the meeting'],
      'm-join': ['by dialling in (dial-in)', 'Joining'],
      'm-soon': ['Will be joined: you let it in'],
      'm-later': ['Microsoft Teams', 'Will be joined: the organiser is on your list'],
      'm-ended': ['by link (hosted bot)', 'Over: the conversation was finished'],
      'm-missed': ['Missed: it had started too long ago'],
      'm-cancelled': ['Cancelled: the organiser cancelled it'],
      'm-skipped': ['Not joined: it has no link or number that this receptionist can use'],
      'm-declined': ['Declined: you said no'],
      'm-failed': ['Did not work: the meeting was locked', 'You had it joined by hand.'],
    })) {
      const text = card(id).textContent ?? '';
      for (const part of words) expect(text, id).toContain(part);
      expect(text, id).not.toMatch(/[a-z]_[a-z]|channel\./);
      expect(card(id).querySelector('time')?.textContent, id).not.toBe('');
    }
    expect(card('m-held-1').textContent).toContain('Quarterly review');

    // Only what can still be done is offered. A missed one that goes on leads to the form.
    const buttons = (id: string) =>
      within(card(id))
        .getAllByRole('button')
        .map((button) => button.textContent);
    // A meeting coming up or under way offers the call screen too (s24-screen-shell).
    expect(buttons('m-held-1')).toEqual(['Approve', 'Decline', 'Open the meeting', 'Call screen', 'Details']);
    // It is called by its number, so it can be given the last phone call (PANT-4256).
    const planned = ['Decline', 'Open the meeting', 'Let it take my last phone call', 'Call screen', 'Details'];
    expect(buttons('m-soon')).toEqual(planned);
    expect(buttons('m-in')).toEqual(['Open the meeting', 'I am in it, leave', 'Leave', 'Call screen', 'Details']);
    expect(buttons('m-missed-on')).toEqual(['Join now', 'Details']);
    expect(buttons('m-missed')).toEqual(['Details']);

    // A change on the stream reads the list again.
    server.meetings = server.meetings.map((row) => (row.id === 'm-join' ? { ...row, state: 'in_meeting' } : row));
    push(meetingState('m-join', 'in_meeting'));
    await waitFor(() => expect(card('m-join').dataset.state).toBe('in_meeting'));
  });

  it('has an empty, a loading, an error and an offline state', async () => {
    const empty = await renderMeetings(meetingsServer());
    expect(screen.getByRole('heading', { name: 'No meetings' })).toBeTruthy();
    expect(screen.getByRole('form', { name: 'Join a meeting' })).toBeTruthy();
    empty.unmount();

    const broken = meetingsServer();
    broken.broken = true;
    const failed = await renderMeetings(broken);
    expect(screen.getByText('Meetings unavailable')).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'No meetings' })).toBeNull();
    failed.unmount();

    // Offline from the start, then with a list that was there: it stays, marked as old.
    const away = meetingsServer([meeting('m-1', 30)]);
    away.offline = true;
    const { push } = await renderMeetings(away);
    expect(screen.getByText(/Cardea does not answer\. Trying again\./)).toBeTruthy();
    away.offline = false;
    push(meetingState('m-1', 'held'));
    await waitFor(() => expect(rowsOf('Held')).toEqual(['m-1']));
    expect(screen.queryByText(/does not answer/)).toBeNull();
    away.offline = true;
    push(meetingState('m-1', 'held'));
    expect(await screen.findByText(/Cardea does not answer\. This is the list as it was at/)).toBeTruthy();
    expect(rowsOf('Held')).toEqual(['m-1']);
  });

  it('shows that it loads, and shows nothing of another receptionist meanwhile', async () => {
    const server = meetingsServer([meeting('m-1', 30)]);
    const loading = renderMeetings(server);
    expect(screen.getByText('Loading meetings…')).toBeTruthy();
    await loading;
    expect(screen.queryByText('Loading meetings…')).toBeNull();
    expect(server.ran.every(({ input }) => input.slug === 'front-desk')).toBe(true);
  });
});
