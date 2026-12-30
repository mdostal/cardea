// J3.113: one held meeting is let in or kept out, each with the operation's exact confirmation.
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { actions, meeting, meetingsServer } from '../support/meetings';
import { card, pressed, renderMeetings, rowsOf } from '../support/meetings-screen';
import { SLUG } from '../support/screens';

const answer = async (title: string, button: string) => {
  const sheet = await screen.findByRole('alertdialog', { name: title });
  const text = sheet.querySelector('.dialog-text')?.textContent;
  await userEvent.click(within(sheet).getByRole('button', { name: button }));
  return text;
};

describe('J3.113 deciding about a held meeting', () => {
  it('approve and decline with confirmation', async () => {
    const server = meetingsServer([meeting('m-1', 30), meeting('m-2', 60), meeting('m-3', 90)]);
    await renderMeetings(server);

    // Cancelled: nothing ran and nothing moved.
    await userEvent.click(pressed('m-1', 'Approve'));
    await answer('Let Cardea join this meeting?', 'Cancel');
    expect(actions(server)).toEqual([]);
    expect(rowsOf('Held')).toEqual(['m-1', 'm-2', 'm-3']);

    await userEvent.click(pressed('m-1', 'Approve'));
    const approved = await answer('Let Cardea join this meeting?', 'Approve');
    expect(approved).toBe(`Have ${SLUG} join meeting m-1 at its start.`);
    await waitFor(() => expect(rowsOf('Upcoming')).toEqual(['m-1']));
    expect(rowsOf('Held')).toEqual(['m-2', 'm-3']);
    expect(actions(server)).toEqual([
      { name: 'meetings.approve', input: { slug: SLUG, id: 'm-1', confirm: approved } },
    ]);
    expect(screen.getByText('Approved: Cardea joins it at its start.')).toBeTruthy();

    await userEvent.click(pressed('m-2', 'Decline'));
    const declined = await answer('Decline this meeting?', 'Decline');
    expect(declined).toBe(`Keep ${SLUG} out of meeting m-2. This cannot be taken back.`);
    await waitFor(() => expect(rowsOf('Past')).toEqual(['m-2']));
    expect(actions(server)).toHaveLength(2);
    expect(actions(server)[1]).toEqual({
      name: 'meetings.decline',
      input: { slug: SLUG, id: 'm-2', confirm: declined },
    });

    // Refused: the reason is there in words and the meeting stays where it was.
    const reason = 'The meeting cannot be joined: the receptionist is in another meeting, or will be, at that time.';
    server.refuse('meetings.approve', reason);
    await userEvent.click(pressed('m-3', 'Approve'));
    await answer('Let Cardea join this meeting?', 'Approve');
    expect(await screen.findByText(reason)).toBeTruthy();
    expect(rowsOf('Held')).toEqual(['m-3']);
    expect(actions(server)).toHaveLength(2);
  });

  it('lets a planned meeting that is called take the last phone call, and offers it for no other', async () => {
    const planned = { state: 'scheduled', reason: null } as const;
    const server = meetingsServer([
      meeting('m-1', 30, { ...planned, way_in: 'dial_in', can_take_last_call: true }),
      // A Twilio line, one that was given it before, or calling not allowed: the server says that it cannot.
      meeting('m-2', 60, { ...planned, way_in: 'dial_in', can_take_last_call: false }),
    ]);
    await renderMeetings(server);
    const button = 'Let it take my last phone call';
    expect(within(card('m-2')).queryByRole('button', { name: button })).toBeNull();
    await userEvent.click(pressed('m-1', button));
    const text = await answer('Let this meeting take your last phone call?', 'Allow it');
    expect(actions(server)).toEqual([
      { name: 'meetings.approve', input: { slug: SLUG, id: 'm-1', last_call: true, confirm: text } },
    ]);
    expect(await screen.findByText('Allowed: this meeting may take your last phone call.')).toBeTruthy();
    expect(server.lastCall).toEqual(['m-1']);
  });

  it('has the choice how it is in the meeting beside the button for the last call, and each does its own (PANT-4301)', async () => {
    const server = meetingsServer([
      meeting('m-1', 30, { state: 'scheduled', reason: null, way_in: 'dial_in', can_take_last_call: true }),
    ]);
    await renderMeetings(server);
    const pick = await within(card('m-1')).findByRole('combobox', { name: 'In this meeting' });
    await userEvent.selectOptions(pick, 'Listen only');
    await within(card('m-1')).findByRole('checkbox', { name: 'Answers when spoken to by name' });
    expect(server.lastCall).toEqual([]);
    await userEvent.click(pressed('m-1', 'Let it take my last phone call'));
    await answer('Let this meeting take your last phone call?', 'Allow it');
    await waitFor(() => expect(server.lastCall).toEqual(['m-1']));
    expect(server.stances['m-1']).toMatchObject({ stance: 'notes' });
    expect((within(card('m-1')).getByRole('combobox', { name: 'In this meeting' }) as HTMLSelectElement).value).toBe(
      'notes',
    );
  });

  it('approving one that waits for the last call says what callers get, and allows exactly that', async () => {
    const server = meetingsServer([meeting('m-1', 30, { reason: 'no_line_free', way_in: 'dial_in' })]);
    await renderMeetings(server);
    await userEvent.click(pressed('m-1', 'Approve'));
    const sheet = await screen.findByRole('alertdialog', { name: 'Let Cardea join this meeting?' });
    expect(sheet.textContent).toContain('gets no ring');
    await answer('Let Cardea join this meeting?', 'Approve');
    await waitFor(() => expect(actions(server)).toHaveLength(1));
    expect(actions(server)[0]?.input).toMatchObject({ id: 'm-1', last_call: true });
  });

  it('leaves the meeting it is in, and reads the calendar when asked', async () => {
    const server = meetingsServer([meeting('m-1', -5, { state: 'in_meeting' })]);
    await renderMeetings(server);
    await userEvent.click(pressed('m-1', 'I am in it, leave'));
    expect(await screen.findByText('Cardea leaves the meeting to you.')).toBeTruthy();
    await userEvent.click(pressed('m-1', 'Leave'));
    expect(await screen.findByText('Cardea leaves the meeting.')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Read the calendar now' }));
    expect(await screen.findByText('The calendar was read: 2 changes.')).toBeTruthy();
    expect(actions(server)).toEqual([
      { name: 'meetings.leave', input: { slug: SLUG, id: 'm-1', handed_over: true } },
      { name: 'meetings.leave', input: { slug: SLUG, id: 'm-1' } },
      { name: 'meetings.sync', input: { slug: SLUG } },
    ]);
    expect(card('m-1')).toBeTruthy();

    // With no calendar the operation says so, in its own sentence.
    server.refuse('meetings.sync', 'front-desk has no calendar to read.');
    await userEvent.click(screen.getByRole('button', { name: 'Read the calendar now' }));
    expect(await screen.findByText(/Nothing was changed|no calendar to read/)).toBeTruthy();
  });
});
