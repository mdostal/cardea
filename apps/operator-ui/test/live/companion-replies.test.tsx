// S18.30 (s18-operator-replies, PANT-3350) on the live panel: while the assistant sits in, the operator answers it
// privately with the same operations as the CLI and the Slack DM. Once "stay quiet" is applied the panel says so
// and offers nothing more for the rest of the call. The outcome comes from `companion.state` events, codes only.
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { StreamEvent } from '../../src/api/events';
import { push, renderPanel } from '../support/live';
import { actions, clientOf, meeting, meetingState, meetingsServer } from '../support/meetings';
import { fakeServices } from '../support/render';
import { SLUG } from '../support/screens';

const bar = () => screen.getByRole('region', { name: 'Meeting' });
const replies = () => within(bar()).getByRole('group', { name: 'Your assistant' });

let seq = 9_000;
const replied = (meetingId: string, data: Record<string, unknown>): StreamEvent => ({
  seq: ++seq,
  type: 'companion.state',
  sessionId: '',
  meetingId,
  at: new Date().toISOString(),
  data: { step: 'reply', ...data },
  untrusted: {},
});

function sittingIn() {
  const server = meetingsServer([meeting('m-1', -1, { state: 'in_meeting' })]);
  const { services } = renderPanel({ services: fakeServices({ client: clientOf(server) }) });
  push(services, [meetingState('m-1', 'in_meeting'), meetingState('m-1', 'sitting_in')]);
  return { server, services };
}

describe('S18.30: answering the assistant on the live panel', () => {
  it('is offered only while it sits in', () => {
    const server = meetingsServer([meeting('m-1', -1, { state: 'in_meeting' })]);
    const { services } = renderPanel({ services: fakeServices({ client: clientOf(server) }) });
    push(services, [meetingState('m-1', 'in_meeting')]);
    expect(within(bar()).queryByRole('group', { name: 'Your assistant' })).toBeNull();
    push(services, [meetingState('m-1', 'sitting_in')]);
    expect(replies().dataset.companionQuiet).toBe('false');
  });

  it('sends each ready word, an ask and a line as their operations', async () => {
    const { server } = sittingIn();
    const names = within(replies())
      .getAllByRole('button')
      .map((button) => button.textContent);
    expect(names).toEqual(['Stay quiet', 'More', 'Less', 'Useful', 'Not useful', 'Ask', 'Say']);

    await userEvent.click(within(replies()).getByRole('button', { name: 'Less' }));
    await waitFor(() => expect(actions(server)).toHaveLength(1));
    await userEvent.click(within(replies()).getByRole('button', { name: 'Not useful' }));
    await waitFor(() => expect(actions(server)).toHaveLength(2));

    await userEvent.type(within(replies()).getByLabelText('Ask about'), 'pricing');
    await userEvent.click(within(replies()).getByRole('button', { name: 'Ask' }));
    await waitFor(() => expect(actions(server)).toHaveLength(3));
    await userEvent.type(within(replies()).getByLabelText('Say'), 'One moment, please.');
    await userEvent.click(within(replies()).getByRole('button', { name: 'Say' }));
    await waitFor(() => expect(actions(server)).toHaveLength(4));

    expect(actions(server)).toEqual([
      { name: 'meetings.companion.reply', input: { slug: SLUG, id: 'm-1', reply: 'less' } },
      { name: 'meetings.companion.reply', input: { slug: SLUG, id: 'm-1', reply: 'not_useful' } },
      { name: 'meetings.companion.reply.ask', input: { slug: SLUG, id: 'm-1', topic: 'pricing' } },
      { name: 'meetings.companion.reply.say', input: { slug: SLUG, id: 'm-1', line: 'One moment, please.' } },
    ]);
    // A sent ask or line leaves its box empty.
    expect((within(replies()).getByLabelText('Ask about') as HTMLInputElement).value).toBe('');
    expect((within(replies()).getByLabelText('Say') as HTMLInputElement).value).toBe('');
  });

  it('offers read and decline only while this meeting has an unread note or pending line', async () => {
    const { server, services } = sittingIn();
    const room = (state: string): StreamEvent => ({
      ...replied('m-1', {}),
      type: 'companion.room_line',
      data: { lineId: 'r1', state },
    });
    const note: StreamEvent = { ...replied('m-1', {}), type: 'companion.note', data: { noteId: 'n1' } };
    push(services, [note, room('pending')]);
    await userEvent.click(within(replies()).getByRole('button', { name: 'Mark latest note read' }));
    await userEvent.click(within(replies()).getByRole('button', { name: 'Decline pending line' }));
    expect(actions(server)).toEqual(
      ['read', 'decline'].map((reply) => ({
        name: 'meetings.companion.reply',
        input: { slug: SLUG, id: 'm-1', reply },
      })),
    );
    push(services, [replied('m-1', { reply: 'read', noteId: 'n1', result: 'applied' }), room('dropped')]);
    expect(replies().textContent).not.toMatch(/Mark latest note read|Decline pending line/);
  });

  it('shows what became of a reply, and a refusal', async () => {
    const { server, services } = sittingIn();
    push(services, [replied('m-1', { reply: 'more', result: 'applied', notesPerCall: 12, gapSeconds: 30 })]);
    expect(replies().textContent).toContain('More notes, within the set range.');
    push(services, [replied('m-1', { result: 'refused', reason: 'protected' })]);
    expect(replies().textContent).toContain('A reply never changes rules, permissions, knowledge levels or settings.');
    // Somebody else in Slack: shown, nothing changed.
    push(services, [replied('m-1', { result: 'ignored', reason: 'other_user' })]);
    expect(replies().textContent).toContain('Somebody else sent a reply in Slack; it was ignored.');

    server.refuse('meetings.companion.reply.say', 'That line cannot be said.');
    await userEvent.type(within(replies()).getByLabelText('Say'), 'Too soon.');
    await userEvent.click(within(replies()).getByRole('button', { name: 'Say' }));
    await waitFor(() => expect(replies().textContent).toContain('That line cannot be said.'));
    expect((within(replies()).getByLabelText('Say') as HTMLInputElement).value).toBe('Too soon.');
  });

  it('after "stay quiet" it says so and offers nothing more, for the rest of the call', async () => {
    const { server, services } = sittingIn();
    await userEvent.click(within(replies()).getByRole('button', { name: 'Stay quiet' }));
    await waitFor(() =>
      expect(actions(server)).toEqual([
        { name: 'meetings.companion.reply', input: { slug: SLUG, id: 'm-1', reply: 'stay_quiet' } },
      ]),
    );
    push(services, [replied('m-1', { reply: 'stay_quiet', result: 'applied' })]);
    const quiet = bar().querySelector('[data-companion-quiet="true"]');
    expect(quiet?.textContent).toContain(
      'Staying quiet: no more notes and nothing said in the room for the rest of this call.',
    );
    expect(within(bar()).queryByRole('group', { name: 'Your assistant' })).toBeNull();
    expect(within(bar()).queryByRole('button', { name: 'Say' })).toBeNull();
    // A later refusal does not bring the controls back.
    push(services, [replied('m-1', { reply: 'more', result: 'refused', reason: 'quiet' })]);
    expect(bar().querySelector('[data-companion-quiet="true"]')).not.toBeNull();
  });

  it('a reply for another meeting is not shown on this one', () => {
    const { services } = sittingIn();
    push(services, [replied('m-2', { reply: 'stay_quiet', result: 'applied' })]);
    expect(replies().dataset.companionQuiet).toBe('false');
  });
});
