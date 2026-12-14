// Telegram adapter harness for the message channel conformance suite (c4-telegram-adapter, C4.81).
import { createChatSdkChannel } from '../../../src/adapters/channel/chat-sdk/index.js';
import { FAKE_BOT, FakeTelegram, fakeTelegramToken } from '../../support/fake-telegram.js';
import type { MessageHarnessFile } from '../message-channel.suite.js';

const PERSON = { id: 7_000_001 };

export const harness: MessageHarnessFile = {
  id: 'channel.telegram',
  async create() {
    const fake = new FakeTelegram();
    const { parts } = createChatSdkChannel({
      platform: 'telegram',
      botToken: fakeTelegramToken(),
      transport: fake.transport,
    });
    const chat = { chat: { id: PERSON.id, type: 'private' } };
    return {
      parts,
      thread: { id: String(PERSON.id) },
      async person(text, opts = {}) {
        if (opts.attachments) return fake.files(PERSON, text, 1);
        return String((await fake.say(PERSON, text)).message?.message_id);
      },
      own: async (text) => void (await fake.say(FAKE_BOT, text, chat)),
      automated: async (text) => void (await fake.say({ id: 8_000_002, is_bot: true }, text, chat)),
      edit: (messageRef, text) => fake.edit(PERSON, messageRef, text),
      // Telegram never tells a bot that a message was deleted, so there is no `delete`.
      delivered: () => fake.delivered(),
      dispose: () => parts.dispose(),
    };
  },
};
