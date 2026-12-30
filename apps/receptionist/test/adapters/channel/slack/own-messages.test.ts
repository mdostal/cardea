// C4.40: Own messages and messages from other apps/bots are dropped before the runner.
import { describe, expect, it } from 'vitest';
import { slackChannelDescriptor } from '../../../../src/adapters/channel/slack/descriptor.js';
import { SLACK_SECRETS } from '../../../../src/adapters/channel/slack/settings.js';
import { FakeSlackHarness, fakeAppToken, fakeBotToken } from '../../../support/fake-slack.js';
import { openGate } from '../../../support/permits.js';
import { flushTicks, memoryScope, scriptedHost } from './_helpers.js';

describe('channel.slack own and bot messages', () => {
  it('bots do not converse', async () => {
    const fake = new FakeSlackHarness();
    const desc = slackChannelDescriptor({ transport: fake.transport });
    const scope = memoryScope('studio', {
      [SLACK_SECRETS.BOT_TOKEN]: fakeBotToken('bot-filter-token'),
      [SLACK_SECRETS.APP_TOKEN]: fakeAppToken('bot-filter-app'),
    });
    const channel = await desc.create(
      scope,
      { mode: 'socket' },
      {
        salt: 'salt-bots',
        audience: () => 'guests',
        gate: openGate,
        limits: () => ({ idleMinutes: 30, messagesPerMinute: 20, sessionsPerDay: 10, connectionSessionsPerDay: 200 }),
        clock: { now: () => 1_700_000_000_000 },
        resolveContact: (id) => id,
        onError: () => {},
      },
    );

    const { host, sessions } = scriptedHost({ replies: ['Should never be sent'] });
    const stop = new AbortController();
    const running = channel.run(host, stop.signal);
    await flushTicks();

    await fake.sendOwnMessage('I am the bot itself.', 'D0BOTS1');
    await fake.sendBotMessage('I am another app.', 'D0BOTS1');
    await flushTicks();

    expect(sessions).toHaveLength(0);
    expect(fake.posts).toHaveLength(0);

    stop.abort();
    await running;
    await channel.dispose();
  });
});
