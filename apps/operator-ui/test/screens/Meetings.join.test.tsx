// J3.114: joining by hand sends one call and keeps nothing of what was typed.
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { actions, DIGITS, LINK, MARKER, meeting, meetingsServer, NUMBER, WAY_BY_NUMBER } from '../support/meetings';
import { pressed, renderMeetings, rowsOf } from '../support/meetings-screen';
import { SLUG } from '../support/screens';

const field = () => screen.getByRole<HTMLInputElement>('textbox', { name: 'Meeting link, or number and digits' });
const form = () => screen.getByRole('form', { name: 'Join a meeting' });

async function join(way: string, go = 'Join') {
  await userEvent.clear(field());
  await userEvent.type(field(), way);
  await userEvent.click(within(form()).getByRole('button', { name: 'Join' }));
  const sheet = await screen.findByRole('alertdialog', { name: 'Join this meeting now?' });
  const text = sheet.querySelector('.dialog-text')?.textContent ?? '';
  await userEvent.click(within(sheet).getByRole('button', { name: go }));
  return text;
}

function expectNothingKept(history: readonly string[]) {
  expect(field().value).toBe('');
  const kept = [
    document.documentElement.outerHTML,
    window.location.href,
    history.join(' '),
    JSON.stringify({ ...localStorage, ...sessionStorage }),
  ].join('\n');
  for (const part of [MARKER, DIGITS, NUMBER]) expect(kept).not.toContain(part);
}

describe('J3.114 the join form', () => {
  it('join by hand', async () => {
    const server = meetingsServer();
    const { location } = await renderMeetings(server);

    // By its link. The confirmation names the platform and not the link.
    const byLink = await join(LINK);
    expect(byLink).toContain('by a Zoom link');
    expect(byLink).not.toContain(MARKER);
    await waitFor(() => expect(rowsOf('Now')).toEqual(['m-hand']));
    // "I will be there myself" is chosen until it is taken away (PANT-4525).
    expect(actions(server)).toEqual([
      { name: 'meetings.join', input: { slug: SLUG, way_in: LINK, operator_there: 'yes', confirm: byLink } },
    ]);
    expectNothingKept(location.history);

    // By number and digits.
    const byNumber = await join(WAY_BY_NUMBER);
    expect(byNumber).toContain(`the number ${NUMBER}`);
    expect(byNumber).not.toContain(DIGITS);
    await waitFor(() => expect(actions(server)).toHaveLength(2));
    await waitFor(() => expectNothingKept(location.history));

    // Every refusal is a sentence, and what was typed is gone all the same.
    for (const reason of [
      'The meeting cannot be joined: the receptionist may not call its number (meetings.dial_in.allowed_countries says which countries it may call).',
      'The meeting cannot be joined: the receptionist is in another meeting, or will be, at that time.',
      'The meeting cannot be joined: the receptionist already has as many meetings that day as it may join (meetings.max_joins_per_day).',
    ]) {
      server.refuse('meetings.join', reason);
      await join(WAY_BY_NUMBER);
      expect(await within(form()).findByText(reason)).toBeTruthy();
      expectNothingKept(location.history);
    }
    expect(actions(server)).toHaveLength(2);

    // A platform it does not know is refused before any question.
    await userEvent.type(field(), `https://meet.example.com/${MARKER}`);
    await userEvent.click(within(form()).getByRole('button', { name: 'Join' }));
    expect(await within(form()).findByText(/There is no meeting link in that/)).toBeTruthy();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expectNothingKept(location.history);
    expect(actions(server)).toHaveLength(2);
  });

  it('not confirmed: nothing is joined, and the text is still there to correct', async () => {
    const server = meetingsServer();
    await renderMeetings(server);
    await join(LINK, 'Cancel');
    expect(actions(server)).toEqual([]);
    expect(field().value).toBe(LINK);
  });

  it('only take notes (PANT-4249): chosen for one meeting, said before it goes, and off again after', async () => {
    const server = meetingsServer();
    await renderMeetings(server);
    const only = () => within(form()).getByRole<HTMLInputElement>('checkbox', { name: 'Only take notes' });
    expect(only().checked).toBe(false);
    // The label is the whole line that is pressed: it has the page's height for a finger.
    expect(only().closest('label')?.classList.contains('row')).toBe(true);
    await userEvent.click(within(form()).getByText('Only take notes'));
    expect(only().checked).toBe(true);
    await userEvent.type(field(), LINK);
    await userEvent.click(within(form()).getByRole('button', { name: 'Join' }));
    const sheet = await screen.findByRole('alertdialog', { name: 'Join this meeting now?' });
    expect(sheet.textContent).toContain('stays quiet until the others have left');
    await userEvent.click(within(sheet).getByRole('button', { name: 'Join' }));
    await waitFor(() => expect(actions(server)).toHaveLength(1));
    expect(actions(server)[0]?.input).toMatchObject({ slug: SLUG, way_in: LINK, notes: true });
    await waitFor(() => expect(only().checked).toBe(false));

    await join(WAY_BY_NUMBER);
    await waitFor(() => expect(actions(server)).toHaveLength(2));
    expect(actions(server)[1]?.input).not.toHaveProperty('notes');
  });

  it('a missed meeting that still goes on leads to the form', async () => {
    const server = meetingsServer([meeting('m-1', -10, { state: 'missed', reason: 'unknown_organiser' })]);
    await renderMeetings(server);
    await userEvent.click(pressed('m-1', 'Join now'));
    expect(document.activeElement).toBe(field());
  });
});
