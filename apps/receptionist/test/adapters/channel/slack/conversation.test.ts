// C4.38: A direct message is a conversation; a mention in a shared channel gets only the fixed line.
import { describe, expect, it } from 'vitest';
import { slackChannelDescriptor } from '../../../../src/adapters/channel/slack/descriptor.js';
import { SLACK_SECRETS } from '../../../../src/adapters/channel/slack/settings.js';
import { TEXT_LINES } from '../../../../src/channels/text/lines.js';
import { FakeSlackHarness, fakeAppToken, fakeBotToken } from '../../../support/fake-slack.js';
import { openGate } from '../../../support/permits.js';
import { flushTicks, memoryScope, scriptedHost } from './_helpers.js';

describe('channel.slack conversation', () => {
  it('a direct message is a conversation', async () => {
    const fake = new FakeSlackHarness();
    const desc = slackChannelDescriptor({ transport: fake.transport });
    const scope = memoryScope('studio', {
      [SLACK_SECRETS.BOT_TOKEN]: fakeBotToken('conv-bot-token'),
      [SLACK_SECRETS.APP_TOKEN]: fakeAppToken('conv-app-token'),
    });
    const channel = await desc.create(
      scope,
      { mode: 'socket' },
      {
        salt: 'salt-conv',
        audience: () => 'guests',
        gate: openGate,
        limits: () => ({ idleMinutes: 30, messagesPerMinute: 20, sessionsPerDay: 10, connectionSessionsPerDay: 200 }),
        clock: { now: () => 1_700_000_000_000 },
        resolveContact: (id) => id,
        onError: () => {},
      },
    );

    const { host, sessions } = scriptedHost({
      onTurn: (_text, idx) => {
        if (idx === 0) return { reply: 'Who is calling?' };
        if (idx === 1) return { reply: 'What is the message?' };
        return { reply: 'Thank you, I have taken your message.', finish: true };
      },
    });

    const stop = new AbortController();
    const running = channel.run(host, stop.signal);
    await flushTicks();

    await fake.sendMessage({ channel: 'D0CONV1', user: 'U0GUEST1', text: 'Hello' });
    await flushTicks();
    await fake.sendMessage({ channel: 'D0CONV1', user: 'U0GUEST1', text: 'Example Visitor' });
    await flushTicks();
    await fake.sendMessage({ channel: 'D0CONV1', user: 'U0GUEST1', text: 'Please call me back.' });
    await flushTicks();

    expect(fake.deliveredIn('D0CONV1')).toEqual([
      'Who is calling?',
      'What is the message?',
      'Thank you, I have taken your message.',
    ]);
    expect(sessions).toHaveLength(1);
    expect(sessions[0]?.turns).toEqual(['Hello', 'Example Visitor', 'Please call me back.']);
    expect(sessions[0]?.finished).toBe('engine');

    // Mention in a shared channel gets only the fixed line, no model call.
    await fake.sendMessage({
      channel: 'C0SHARED1',
      channelType: 'channel',
      user: 'U0GUEST2',
      text: '<@U0BOTSELF> can you help?',
      mention: true,
    });
    await flushTicks();

    expect(fake.deliveredIn('C0SHARED1')).toEqual([TEXT_LINES.mention]);
    expect(sessions).toHaveLength(1);

    stop.abort();
    await running;
    await channel.dispose();
  });
});
