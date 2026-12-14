// Slack adapter harness for the message channel conformance suite (c4-slack-adapter, C4.35).
import { createChatSdkChannel } from '../../../src/adapters/channel/chat-sdk/index.js';
import { FakeSlackHarness, fakeAppToken, fakeBotToken } from '../../support/fake-slack.js';
import type { MessageHarnessFile } from '../message-channel.suite.js';

const THREAD = 'D0CONFORM1';

export const harness: MessageHarnessFile = {
  id: 'channel.slack',
  async create() {
    const fake = new FakeSlackHarness({ teamId: 'T0CONFORM', botUserId: 'U0BOTCONF' });
    const { parts } = createChatSdkChannel({
      platform: 'slack',
      mode: 'socket',
      botToken: fakeBotToken('conformance-token'),
      appToken: fakeAppToken('conformance-token'),
      transport: fake.transport,
    });
    return {
      parts,
      thread: { id: THREAD },
      person: (text, opts = {}) => fake.sendMessage({ channel: THREAD, text, attachments: opts.attachments }),
      own: (text) => fake.sendOwnMessage(text, THREAD),
      automated: (text) => fake.sendBotMessage(text, THREAD),
      edit: (messageRef, text) => fake.editMessage(messageRef, text, THREAD),
      delete: (messageRef) => fake.deleteMessage(messageRef, THREAD),
      delivered: () => fake.deliveredIn(THREAD),
      dispose: () => parts.dispose(),
    };
  },
};
