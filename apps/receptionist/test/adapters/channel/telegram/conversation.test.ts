// C4.84: a direct message is a conversation and is recorded; a group gets one fixed line when the bot
// is named and nothing else; an operator-only channel takes notices out and no conversation in.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mapTelegramUpdate } from '../../../../src/adapters/channel/chat-sdk/telegram.js';
import { createNoticeDispatcher } from '../../../../src/channels/notices.js';
import { TEXT_LINES } from '../../../../src/channels/text/lines.js';
import { createEventBus } from '../../../../src/events/bus.js';
import { FAKE_BOT } from '../../../support/fake-telegram.js';
import { post } from '../../../support/permits.js';
import { NOTICES_TO, type TelegramRig, telegramRig } from './rig.js';

let rig: TelegramRig | undefined;
afterEach(async () => {
  await rig?.close();
  rig = undefined;
});

const GUEST = { id: 7_000_031 };
const STRANGER = { id: 7_000_032 };
const GROUP = { chat: { id: -7_000_500, type: 'supergroup' } };
const HANDLE = `@${FAKE_BOT.username}`;
const named = (text: string) => ({
  ...GROUP,
  entities: [{ type: 'mention', offset: text.indexOf(HANDLE), length: HANDLE.length }],
});

describe('channel.telegram conversation', () => {
  it('direct conversation, notices, nothing in groups', async () => {
    rig = await telegramRig({
      answer: (req) =>
        req.history.length < 2
          ? { say: 'Who is writing, and what may I pass on?', action: null }
          : {
              say: 'Thank you, noted.',
              action: { type: 'take_message', message: { callerName: 'Example Guest', reason: 'the estimate' } },
            },
    });
    const r = rig;
    await r.say(GUEST, '/start');
    await r.say(GUEST, 'Example Guest. Please call back about the estimate.');
    const replies = r.fake.delivered(GUEST.id);
    expect(replies[0]).toBe('Who is writing, and what may I pass on?');
    expect(replies[1]).toContain('Thank you, noted.');
    expect(r.fake.calls.some(({ method, payload }) => method === 'sendChatAction' && payload.action === 'typing')).toBe(
      true,
    );
    const [call] = await r.calls();
    expect(call).toMatchObject({ channel_id: 'channel.telegram', outcome: { kind: 'message_taken' } });

    // A group: silent until the bot is named, then one fixed line for good, and never the model.
    const asked = r.model.requests.length;
    await r.say(STRANGER, 'Good morning, all.', GROUP);
    expect(r.fake.delivered(GROUP.chat.id)).toEqual([]);
    const question = `Hello ${HANDLE.toUpperCase()}, are you there?`;
    await r.say(STRANGER, question, { ...GROUP, entities: [{ type: 'mention', offset: 6, length: HANDLE.length }] });
    await r.say(GUEST, `${HANDLE} and again`, named(`${HANDLE} and again`));
    expect(r.fake.delivered(GROUP.chat.id)).toEqual([TEXT_LINES.mention]);
    expect(r.model.requests).toHaveLength(asked);
    expect(r.errors).toEqual([]);

    // For the operator only: a stranger is told once, and the model is not asked.
    r.audience.now = 'operator_only';
    await r.say(STRANGER, 'Hello?');
    expect(r.fake.delivered(STRANGER.id)).toEqual([TEXT_LINES.operatorOnly]);
    expect(r.model.requests).toHaveLength(asked);

    // A message taken on another channel: the notice is sent to the operator's chat, with none of its text.
    const bus = createEventBus({ clock: r.time.clock });
    const notices = createNoticeDispatcher({
      bus,
      channelsOf: () => ({ running: () => [{ id: 'channel.telegram', instance: r.channel }] }),
      includeSummary: async () => false,
      warn: () => {},
    });
    bus.publish({
      type: 'session.ended',
      scopeId: r.slug,
      sessionId: 'call-0001',
      channel: { id: 'channel.phone-twilio', kind: 'live' },
      data: { outcome: 'message_taken', endedBy: 'engine', durationMs: 1_000, turns: 2 },
    });
    await notices.settled();
    expect(r.fake.delivered(NOTICES_TO)).toHaveLength(1);
    expect(r.fake.delivered(NOTICES_TO)[0]).toContain('A message was taken on channel.phone-twilio');
    notices.close();
  });

  it('several files sent together are one message, and none is opened', async () => {
    rig = await telegramRig();
    const r = rig;
    await r.fake.files(GUEST, 'The plans you asked for.', 3);
    await vi.waitFor(async () => {
      await r.settle();
      expect(r.fake.delivered(GUEST.id)).toHaveLength(2);
    }, 20_000);
    expect(r.fake.delivered(GUEST.id)).toEqual(['Thank you, noted.', TEXT_LINES.files]);
    expect(r.model.requests).toHaveLength(1);
    expect(JSON.stringify(r.model.requests[0])).toContain('3 attachments, not opened');
    expect(r.fake.calls.some(({ method }) => method === 'getFile')).toBe(false);
  });

  it('an edit, a block and what is not a person', async () => {
    rig = await telegramRig();
    const r = rig;
    const { message } = await r.say(GUEST, 'A first line.');
    await r.fake.edit(GUEST, String(message?.message_id), 'A changed line.');
    // An edit of something from before this process started is not a new message.
    await r.fake.edit(GUEST, '1', 'An old line, changed.');
    await r.settle();
    expect(r.model.requests).toHaveLength(1);
    expect(r.notes.map((n) => n.note)).toContain('edited_after_answer');

    // Blocking the bot ends the conversation, as hanging up does.
    expect(await r.calls()).toEqual([]);
    await r.fake.update({
      my_chat_member: { chat: { id: GUEST.id, type: 'private' }, from: GUEST, new_chat_member: { status: 'kicked' } },
    });
    await r.settle();
    expect(await r.calls()).toMatchObject([{ outcome: { kind: 'ended', why: 'caller_hung_up' } }]);

    const chat = { id: GUEST.id, type: 'private' };
    const map = (fields: object) => mapTelegramUpdate({ update_id: 1, ...fields }, FAKE_BOT);
    expect(map({ message: { message_id: 1, chat, from: FAKE_BOT, text: 'Own' } })).toEqual([]);
    expect(map({ message: { message_id: 1, chat, from: { id: 5, is_bot: true }, text: 'Bot' } })).toEqual([]);
    expect(map({ message: { message_id: 1, chat: GROUP.chat, text: 'A channel post' } })).toEqual([]);
    expect(map({ message: { message_id: 1, chat, from: GUEST, pinned_message: {} } })).toEqual([]);
    expect(map({ channel_post: { message_id: 1, chat: GROUP.chat, text: 'A post' } })).toEqual([]);
    // A topic of a chat is its own thread, and a reply goes back into it.
    expect(
      map({ message: { message_id: 1, chat, from: GUEST, text: 'Hi', is_topic_message: true, message_thread_id: 9 } }),
    ).toMatchObject([{ thread: { id: `${GUEST.id}/9` } }]);
    await post(r.channel, { id: `${GUEST.id}/9` }, 'In the topic.');
    expect(r.fake.calls.at(-1)?.payload).toMatchObject({ chat_id: String(GUEST.id), message_thread_id: 9 });
  });

  it('the operator takes over in the same chat', async () => {
    rig = await telegramRig();
    const r = rig;
    await r.say(GUEST, 'I need to speak to a person.');
    const live = r.ofType('session.started')[0]?.sessionId as string;
    await r.call('calls.live.take', { slug: r.slug, session_id: live }, true);
    await r.call('calls.live.say', { slug: r.slug, session_id: live, line: 'Hello, this is the operator.' });
    await r.say(GUEST, 'Thank you, here is my question.');
    expect(r.fake.delivered(GUEST.id)).toEqual(['Thank you, noted.', 'Hello, this is the operator.']);
    expect(r.model.requests).toHaveLength(1);
  });
});
