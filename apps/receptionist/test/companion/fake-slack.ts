// Stand-ins for the private notes tests (s18-private-notes): a Slack Web API that knows a few conversations and
// records what is posted, and secrets kept in memory. No network. Placeholder ids only.
import type { SecretBackend, SecretKey } from '@cardea/conversation';
import type { SlackConversationInfo, SlackTransport } from '../../src/adapters/channel/chat-sdk/types.js';

export const OPERATOR = 'U0OPERATOR1';
export const COLLEAGUE = 'U0COLLEAGUE';
export const OPERATOR_DM = 'D0OPERATOR1';
export const COLLEAGUE_DM = 'D0COLLEAGUE';
export const CHANNEL = 'C0GENERAL01';
export const GROUP = 'G0PRIVATE01';
export const GROUP_DM = 'D0GROUPDM01';

export interface FakeSlack extends SlackTransport {
  readonly posted: { channel: string; text: string }[];
  /** Every post throws from now on. */
  fail: boolean;
}

export function fakeSlack(): FakeSlack {
  const conversations = new Map<string, SlackConversationInfo>([
    [OPERATOR_DM, { isIm: true, isMpim: false, isChannel: false, user: OPERATOR }],
    [COLLEAGUE_DM, { isIm: true, isMpim: false, isChannel: false, user: COLLEAGUE }],
    [GROUP_DM, { isIm: false, isMpim: true, isChannel: false }],
    [CHANNEL, { isIm: false, isMpim: false, isChannel: true }],
    [GROUP, { isIm: false, isMpim: false, isChannel: true }],
  ]);
  const dms = new Map([
    [OPERATOR, OPERATOR_DM],
    [COLLEAGUE, COLLEAGUE_DM],
  ]);
  const slack: FakeSlack = {
    posted: [],
    fail: false,
    async postMessage(channel, text) {
      if (slack.fail) throw new Error('slack is down');
      slack.posted.push({ channel, text });
      return { ts: String(slack.posted.length) };
    },
    async openDm(user) {
      const channel = dms.get(user);
      if (channel === undefined) throw new Error('user_not_found');
      return { channel };
    },
    async conversationInfo(channel) {
      const info = conversations.get(channel);
      if (info === undefined) throw new Error('channel_not_found');
      return info;
    },
  };
  return slack;
}

export function memorySecrets(): SecretBackend & { readonly values: Map<string, string> } {
  const values = new Map<string, string>();
  const name = (key: SecretKey) => `${key.scope}/${key.adapterId}/${key.name}`;
  return {
    values,
    async read(key) {
      return values.get(name(key));
    },
    async write(key, value) {
      values.set(name(key), value);
    },
    async remove(key) {
      values.delete(name(key));
    },
  };
}
