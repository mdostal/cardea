// PANT-4248: "Take notes in my meetings" on the Meetings page: turned on for the operator's own calendars, with how
// many meetings a day; each meeting says whether notes are taken and why not; and the two choices on a meeting.
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { actions, type MeetingsServer, meeting, meetingsServer } from '../support/meetings';
import { renderMeetings } from '../support/meetings-screen';
import { SLUG } from '../support/screens';

const FIRST = 'r'.repeat(32);
const SECOND = 's'.repeat(32);

function withCalendars(): MeetingsServer {
  const server = meetingsServer();
  server.assistant = 'Emily';
  server.yours.calendars = [
    { id: 'work@example.com', name: 'Work', shown: true, busy: true, own: true },
    { id: 'side@example.com', name: 'Side', shown: false, busy: false, own: true },
    { id: 'team@example.com', name: 'Team', shown: false, busy: false },
  ];
  server.yours.coming = [
    { id: FIRST, inMinutes: 60, title: 'Weekly planning', calendar: 'Work' },
    { id: SECOND, inMinutes: 75, title: 'Budget', calendar: 'Work' },
  ];
  return server;
}

const section = () => screen.getByRole('region', { name: 'On your calendars' });
const row = (id: string) => {
  const found = section().querySelector<HTMLElement>(`[data-yours="${id}"]`);
  if (!found) throw new Error(`no row ${id}`);
  return found;
};
const answer = async (title: string, button: string) => {
  const sheet = await screen.findByRole('alertdialog', { name: title });
  await userEvent.click(within(sheet).getByRole('button', { name: button }));
};

describe('PANT-4248 take notes in my meetings', () => {
  it('is turned on for the calendars picked, with a number a day, and turned off again', async () => {
    const server = withCalendars();
    await renderMeetings(server);
    await userEvent.click(await within(section()).findByRole('button', { name: 'Take notes in my meetings' }));
    const work = await within(section()).findByRole<HTMLInputElement>('checkbox', { name: /Work/ });
    // A calendar where Cardea cannot see what they answered is not offered, and that is said.
    expect(within(section()).queryByRole('checkbox', { name: /Team/ })).toBeNull();
    expect(section().textContent).toContain('One more calendar is not offered');
    expect(work.checked).toBe(false);
    const number = within(section()).getByRole<HTMLInputElement>('spinbutton', {
      name: 'The most meetings Emily joins a day',
    });
    expect(number.value).toBe('20');
    await userEvent.click(within(section()).getByRole('button', { name: 'Turn on' }));
    expect(await within(section()).findByText('Choose at least one calendar.')).toBeTruthy();

    await userEvent.click(work);
    await userEvent.click(within(section()).getByRole('button', { name: 'Turn on' }));
    await answer('Take notes in your meetings?', 'Take notes');
    await waitFor(() => expect(section().textContent).toContain('On for one calendar.'));
    expect(actions(server)).toEqual([
      {
        name: 'meetings.yours.notes',
        input: { slug: SLUG, calendars: ['work@example.com'], per_day: 20, confirm: expect.any(String) },
      },
      { name: 'meetings.sync', input: { slug: SLUG } },
    ]);

    await userEvent.click(within(section()).getByRole('button', { name: 'Turn off' }));
    await answer('Stop taking notes in your meetings?', 'Turn off');
    await waitFor(() => expect(section().textContent).toContain('Off. Turn it on'));
    expect(actions(server).filter(({ name }) => name === 'meetings.yours.notes')[1]?.input).toEqual({
      slug: SLUG,
      calendars: [],
      confirm: expect.any(String),
    });
  });

  it('waits for a yes when that is asked, and says that nothing changed yet', async () => {
    const server = withCalendars();
    server.yours.waits = true;
    await renderMeetings(server);
    await userEvent.click(await within(section()).findByRole('button', { name: 'Take notes in my meetings' }));
    await userEvent.click(await within(section()).findByRole('checkbox', { name: /Work/ }));
    await userEvent.click(within(section()).getByRole('button', { name: 'Turn on' }));
    await answer('Take notes in your meetings?', 'Take notes');
    await waitFor(() => expect(section().textContent).toContain('this waits for your yes'));
    expect(section().querySelector('[data-approval="appr-1"]')).toBeTruthy();
    expect(section().textContent).not.toContain('On for');
  });

  it('says of two at the same time which one has nobody, and lets the operator choose', async () => {
    const server = withCalendars();
    const [work] = server.yours.calendars;
    if (work) work.notes = true;
    server.meetings = [
      meeting('m-1', 60, { state: 'scheduled', reason: 'your_meeting' }),
      meeting('m-2', 75, { state: 'skipped', reason: 'busy' }),
    ];
    const [first, second] = server.yours.coming;
    if (first) Object.assign(first, { planned: 'm-1', notes: 'goes' });
    if (second) Object.assign(second, { planned: 'm-2', notes: 'busy' });
    await renderMeetings(server);
    await waitFor(() => expect(row(FIRST).textContent).toContain('Emily takes notes in it'));
    expect(row(SECOND).textContent).toContain('Nobody takes notes in it: Emily is in another meeting then');
    expect(within(row(SECOND)).queryByRole('button', { name: 'Send Emily' })).toBeNull();

    await userEvent.click(within(row(SECOND)).getByRole('button', { name: 'Take notes here instead' }));
    await answer('Take notes in this meeting?', 'Take notes here');
    await waitFor(() => expect(row(FIRST).textContent).toContain('Nobody takes notes in it'));
    expect(actions(server)).toEqual([
      { name: 'meetings.yours.send', input: { slug: SLUG, id: SECOND, instead: true, confirm: expect.any(String) } },
    ]);

    await userEvent.click(within(row(FIRST)).getByRole('button', { name: 'Not this one' }));
    await waitFor(() =>
      expect(actions(server).at(-1)).toEqual({ name: 'meetings.yours.unsend', input: { slug: SLUG, id: 'm-1' } }),
    );
  });

  it('says why no notes are taken, and still lets the assistant be sent', async () => {
    const server = withCalendars();
    const [first, second] = server.yours.coming;
    if (first) first.notes = 'unanswered';
    if (second) second.notes = 'private';
    await renderMeetings(server);
    await waitFor(() => expect(row(FIRST).textContent).toContain('No notes until you accept it'));
    expect(row(SECOND).textContent).toContain('No notes: it is marked private');
    expect(within(row(FIRST)).getByRole('button', { name: 'Send Emily' })).toBeTruthy();
  });
});
