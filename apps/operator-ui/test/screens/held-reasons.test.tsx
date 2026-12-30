// s46-gate (PANT-4339): the Waiting replies page says why a reply was held back, and asks about a message whose end
// nobody knows.
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { expect, it } from 'vitest';
import { OperationError } from '../../src/api/client';
import { createFakeClient, defaultHandlers, type Handlers } from '../support/fake-client';
import { done } from '../support/records';
import { fakeServices, renderApp } from '../support/render';

const REASON =
  'Not sent: our message snd_1 on channel.slack of Monday 2 March has no answer yet. It stays here until they answer.';

const reply = {
  id: 'rpl_1',
  session_id: 's-1',
  channel_id: 'channel.slack',
  thread_id: 'D1',
  contact_id: 'ct_1',
  state: 'held',
  created_at: '2026-03-02T10:00:00.000Z',
  updated_at: '2026-03-02T10:00:00.000Z',
  expires_at: '2999-03-09T10:00:00.000Z',
  stop_reason: REASON,
  send_unknown: false,
};
const text = { source: 'assistant', truncated: false, text: 'Tuesday works.' };

function open(sends: object[] = [], more: object = {}) {
  const state = { sends };
  const fake = createFakeClient({
    ...defaultHandlers(),
    'replies.list': () => done({ replies: [reply] } as never, { 'replies[0].draft_text': text } as never),
    'replies.show': () => done({ reply, conversation: [] } as never, { 'reply.draft_text': text } as never),
    'replies.approve': () => {
      throw new OperationError('refused', REASON, 409);
    },
    'outgoing.list': () => ({ sends: state.sends }),
    'outgoing.settle': (input: { left: string }) => {
      const [send] = state.sends;
      state.sends = [];
      return { send, left: input.left };
    },
    ...more,
  } as unknown as Handlers);
  renderApp({ path: '/replies', width: 1440, services: fakeServices({ client: fake.client }) });
  return fake;
}

it('shows why a reply is held back, and the same when approving it is refused', async () => {
  open();
  fireEvent.click(await screen.findByRole('button', { name: /Slack/ }));
  expect(await screen.findByText(REASON)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Approve and send' }));
  await waitFor(() => expect(screen.getAllByText(REASON).length).toBe(2));
});

it('says that they wrote again, and approving after reading it names what was seen', async () => {
  let newer: object[] = [];
  const asked: unknown[] = [];
  open([], {
    'replies.show': () =>
      done(
        {
          reply: { ...reply, stop_reason: null },
          conversation: [],
          newer,
          seen: `aaaaaaaaaaaa-${newer.length}`,
        } as never,
        { 'reply.draft_text': text } as never,
      ),
    'replies.approve': (input: unknown) => {
      asked.push(input);
      if (asked.length > 1) return { reply };
      newer = [{ channel: 'channel.gmail', at: '2026-03-02T11:00:00.000Z' }];
      throw new OperationError('refused', 'Not sent: a new message came in.', 409);
    },
  });
  fireEvent.click(await screen.findByRole('button', { name: /Slack/ }));
  const approve = await screen.findByRole('button', { name: 'Approve and send' });
  expect(screen.queryByText(/They wrote again/)).toBeNull();
  fireEvent.click(approve);
  expect(await screen.findByText(/They wrote again after this was written: .*Email/)).toBeTruthy();
  expect(screen.getByText('Not sent: a new message came in.')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Approve and send' }));
  expect(await screen.findByText('Reply sent.')).toBeTruthy();
  expect(asked).toEqual([
    { slug: expect.any(String), id: 'rpl_1', seen: 'aaaaaaaaaaaa-0' },
    { slug: expect.any(String), id: 'rpl_1', seen: 'aaaaaaaaaaaa-1' },
  ]);
});

it('asks about a message nobody can say went out, and takes the answer', async () => {
  open([{ id: 'snd_1', channel_id: 'channel.slack', purpose: 'reply', message: 'rpl_0', at: reply.created_at }]);
  await screen.findByRole('heading', { name: 'Did these go out?' });
  fireEvent.click(screen.getByRole('button', { name: 'It did not' }));
  expect(await screen.findByText('Noted: it did not go out.')).toBeTruthy();
  await waitFor(() => expect(screen.queryByRole('heading', { name: 'Did these go out?' })).toBeNull());
});
