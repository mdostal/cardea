// Discord adapter harness for the message channel conformance suite (c4-discord-adapter, C4.88).
import { createChatSdkChannel } from '../../../src/adapters/channel/chat-sdk/index.js';
import { FakeDiscordHarness, fakeDiscordBotToken } from '../../support/fake-discord.js';
import type { MessageHarnessFile } from '../message-channel.suite.js';

const THREAD = '200000000000000099';

export const harness: MessageHarnessFile = {
  id: 'channel.discord',
  async create() {
    const fake = new FakeDiscordHarness({ botUserId: '100000000000000099' });
    const { parts } = createChatSdkChannel({
      platform: 'discord',
      botToken: fakeDiscordBotToken('conformance'),
      transport: fake.transport,
    });
    return {
      parts,
      thread: { id: THREAD },
      person: (text, opts = {}) =>
        fake.sendMessage({ channelId: THREAD, channelType: 'dm', text, attachments: opts.attachments }),
      own: (text) => fake.sendOwnMessage(text, THREAD),
      automated: (text) => fake.sendBotMessage(text, THREAD),
      edit: (messageRef, text) => fake.editMessage(messageRef, text, THREAD),
      delete: (messageRef) => fake.deleteMessage(messageRef, THREAD),
      delivered: () => fake.deliveredIn(THREAD),
      dispose: () => parts.dispose(),
    };
  },
};
