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
      if (asked.length > 1) return { reply: { ...reply, state: 'sent' } };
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

it('shows what is already out and what was not read, and approving names it (s46-approve)', async () => {
  const asked: unknown[] = [];
  open([], {
    'replies.show': () =>
      done(
        {
          reply,
          conversation: [],
          newer: [],
          out: [
            { channel: 'channel.gmail', at: '2026-03-02T09:00:00.000Z', other_receptionist: false, by_hand: true },
            { channel: 'channel.telegram', at: '2026-03-02T08:00:00.000Z', other_receptionist: true },
          ],
          unread: ['Other mail with this person was not read.'],
          yes: 'sends',
          seen: 'aaaaaaaaaaaa-1',
        } as never,
        { 'reply.draft_text': text, 'out[0].text': { ...text, text: '<b>Did you get my mail?</b>' } } as never,
      ),
    'replies.approve': (input: unknown) => {
      asked.push(input);
      return done({ reply: { ...reply, state: 'sent' } } as never);
    },
  });
  fireEvent.click(await screen.findByRole('button', { name: /Slack/ }));
  const out = await screen.findByRole('region', { name: 'Already sent, no answer yet' });
  // Their words and ours are text, never markup.
  expect(out.textContent).toContain('<b>Did you get my mail?</b>');
  expect(out.querySelector('b')).toBeNull();
  expect(out.innerHTML).toContain('written by hand in your mailbox');
  expect(out.textContent).toMatch(/Telegram.*another of your assistants/);
  expect(screen.getByText('Other mail with this person was not read.')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Approve and send' }));
  expect(await screen.findByText('Reply sent.')).toBeTruthy();
  expect(asked).toEqual([{ slug: expect.any(String), id: 'rpl_1', seen: 'aaaaaaaaaaaa-1' }]);
});

it('a mail draft kept in Cardea is edited here, and a yes that only writes it says so', async () => {
  const mail = { ...reply, channel_id: 'channel.imap', kept_here: true };
  const written = 'Written into your mailbox as a draft. Send it there by hand.';
  open([], {
    'replies.list': () => done({ replies: [mail] } as never, { 'replies[0].draft_text': text } as never),
    'replies.show': () =>
      done(
        { reply: mail, conversation: [], newer: [], out: [], unread: [], mail: {}, yes: 'writes', seen: null } as never,
        {
          'reply.draft_text': text,
          'mail.to': { ...text, source: 'party', text: 'guest@example.com' },
          'mail.subject': { ...text, source: 'party', text: 'Question' },
        } as never,
      ),
    'replies.approve': () => done({ reply: { ...mail, stop_reason: written } } as never),
  });
  fireEvent.click(await screen.findByRole('button', { name: /mail|imap/i }));
  expect(await screen.findByText('guest@example.com')).toBeTruthy();
  expect(screen.getByText('Question')).toBeTruthy();
  expect(screen.getByLabelText('Reply text')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Approve and send' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Approve and put in my mailbox' }));
  expect(await screen.findByText(written)).toBeTruthy();
});

it('after Save the reasons and the mark are those of the new words (PANT-4343)', async () => {
  let words = 'Wednesday works.';
  const asked: unknown[] = [];
  const said = () => ({ ...text, text: words });
  const reason = () => `The text names ${words.split(' ')[0]}. That does not fit: you are busy then.`;
  open([], {
    'replies.show': () =>
      done(
        {
          reply: { ...reply, stop_reason: null },
          conversation: [],
          newer: [],
          out: [],
          unread: words.startsWith('Friday') ? [] : [reason()],
          seen: `mark of ${words}`,
        } as never,
        { 'reply.draft_text': said() } as never,
      ),
    'replies.edit': (input: { text: string }) => {
      words = input.text;
      return done({ reply: { ...reply, stop_reason: null } } as never, { 'reply.draft_text': said() } as never);
    },
    'replies.approve': (input: unknown) => {
      asked.push(input);
      return done({ reply: { ...reply, state: 'sent' } } as never);
    },
  });
  fireEvent.click(await screen.findByRole('button', { name: /Slack/ }));
  expect(await screen.findByText(/names Wednesday/)).toBeTruthy();
  fireEvent.change(screen.getByLabelText('Reply text'), { target: { value: 'Friday works.' } });
  fireEvent.click(screen.getByRole('button', { name: /^Save/ }));
  expect(await screen.findByText('Draft updated.')).toBeTruthy();
  await waitFor(() => expect(screen.queryByText(/names Wednesday/)).toBeNull());
  fireEvent.click(screen.getByRole('button', { name: 'Approve and send' }));
  await waitFor(() => expect(asked).toMatchObject([{ seen: 'mark of Friday works.' }]));
});
