// S19 ask first (PANT-3366) on the live panel: the ask a meeting sends before it covers for a late
// operator, its four answers as `meetings.cover.reply`, Wait 5 more gone once it was used three times,
// and where it stands once it has decided.
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { push, renderPanel } from '../support/live';
import { actions, clientOf, meeting, meetingCover, meetingState, meetingsServer } from '../support/meetings';
import { fakeServices } from '../support/render';

const bar = () => screen.getByRole('region', { name: 'Meeting' });
const ask = () => within(bar()).getByRole('group', { name: 'Cover for me' });
const at = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

function panel(server: ReturnType<typeof meetingsServer>) {
  return renderPanel({ services: fakeServices({ client: clientOf(server) }) });
}

describe('S19 ask first on the live panel', () => {
  it('shows the ask and sends each answer as meetings.cover.reply', async () => {
    const server = meetingsServer([meeting('m-1', -3, { state: 'in_meeting' })]);
    const { services } = panel(server);
    const starts = Date.now() + 2 * 60_000;
    push(services, [meetingState('m-1', 'in_meeting')]);
    expect(within(bar()).queryByRole('group', { name: 'Cover for me' })).toBeNull();

    push(services, [meetingCover('m-1', { step: 'asked', waiting: 2, startsAtMs: starts, waitsLeft: 3 })]);
    expect(ask().textContent).toContain('2 people are waiting.');
    expect(ask().textContent).toContain(`I start at ${at(starts)}.`);
    const names = within(ask())
      .getAllByRole('button')
      .map((button) => button.textContent);
    expect(names).toEqual(['Start now', 'Wait 5 more', 'Notes only', 'Cancel']);

    await userEvent.click(within(ask()).getByRole('button', { name: 'Wait 5 more' }));
    await waitFor(() =>
      expect(actions(server)).toEqual([
        { name: 'meetings.cover.reply', input: { slug: 'front-desk', id: 'm-1', answer: 'wait_5' } },
      ]),
    );

    // Asked again with no waits left: Wait 5 more is not offered.
    push(services, [
      meetingCover('m-1', { step: 'asked', waiting: 1, startsAtMs: starts + 15 * 60_000, waitsLeft: 0 }),
    ]);
    expect(ask().textContent).toContain('1 person is waiting.');
    expect(within(ask()).queryByRole('button', { name: 'Wait 5 more' })).toBeNull();
    await userEvent.click(within(ask()).getByRole('button', { name: 'Start now' }));
    await waitFor(() => expect(actions(server).at(-1)?.input).toMatchObject({ answer: 'start_now' }));

    // Once it has decided there is nothing left to answer.
    push(services, [
      meetingCover('m-1', { step: 'started', waiting: 1, startsAtMs: starts, waitsLeft: 0, why: 'start_now' }),
    ]);
    expect(within(bar()).queryByRole('group', { name: 'Cover for me' })).toBeNull();
    expect(bar().textContent).toContain('Standing in for you, as you asked.');
  });

  it('S19.43 hand back: the catch-up is untrusted text, and Carry on is sent as meetings.cover.reply', async () => {
    const server = meetingsServer([meeting('m-1', -3, { state: 'in_meeting' })]);
    const { services } = panel(server);
    const starts = Date.now();
    push(services, [meetingState('m-1', 'in_meeting')]);
    push(services, [
      meetingCover('m-1', { step: 'started', waiting: 2, startsAtMs: starts, waitsLeft: 3, why: 'no_answer' }),
    ]);
    await userEvent.click(within(bar()).getByRole('button', { name: 'Hand back' }));
    await waitFor(() => expect(actions(server).at(-1)?.input).toMatchObject({ answer: 'hand_back' }));

    const hostile = '<img src=x onerror="alert(1)"> Discussed: pricing';
    push(services, [
      {
        ...meetingCover('m-1', { step: 'handed_back', waiting: 2, startsAtMs: starts, waitsLeft: 3, by: 'button' }),
        untrusted: { catchUp: { text: hostile, source: 'summary', truncated: false } },
      },
      meetingCover('m-1', { step: 'reply', waiting: 2, startsAtMs: starts, waitsLeft: 3, answer: 'hand_back' }),
    ]);
    expect(bar().textContent).toContain('Handed back to you, as you asked.');
    const block = bar().querySelector('.meeting-cover-catch-up .untrusted');
    expect(block?.textContent).toContain(hostile);
    expect(block?.textContent).toContain('Catch-up, untrusted data');
    expect(bar().querySelector('img')).toBeNull();

    await userEvent.click(within(bar()).getByRole('button', { name: 'Carry on' }));
    await waitFor(() => expect(actions(server).at(-1)?.input).toMatchObject({ answer: 'carry_on' }));
    push(services, [meetingCover('m-1', { step: 'carried_on', waiting: 2, startsAtMs: starts, waitsLeft: 3 })]);
    expect(bar().textContent).toContain('Standing in for you again, as you asked.');
    expect(within(bar()).getByRole('button', { name: 'Hand back' })).toBeTruthy();
  });

  it('an ask for another meeting is not shown on this one', () => {
    const server = meetingsServer([meeting('m-1', -3, { state: 'in_meeting' })]);
    const { services } = panel(server);
    push(services, [meetingState('m-1', 'in_meeting')]);
    push(services, [meetingCover('m-2', { step: 'asked', waiting: 2, startsAtMs: Date.now(), waitsLeft: 3 })]);
    expect(within(bar()).queryByRole('group', { name: 'Cover for me' })).toBeNull();
  });
});
