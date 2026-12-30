// C4.39: Notices in, no conversation on operator_only channel.
import { describe, expect, it } from 'vitest';
import { slackChannelDescriptor } from '../../../../src/adapters/channel/slack/descriptor.js';
import { SLACK_SECRETS } from '../../../../src/adapters/channel/slack/settings.js';
import { createNoticeDispatcher } from '../../../../src/channels/notices.js';
import { TEXT_LINES } from '../../../../src/channels/text/lines.js';
import { createEventBus } from '../../../../src/events/bus.js';
import { FakeSlackHarness, fakeAppToken, fakeBotToken } from '../../../support/fake-slack.js';
import { openGate } from '../../../support/permits.js';
import { flushTicks, memoryScope, scriptedHost } from './_helpers.js';

describe('channel.slack operator_only', () => {
  it('notices in, no conversation', async () => {
    const noticeDest = 'C0OPNOTICES';
    const fake = new FakeSlackHarness({ noticeDestination: noticeDest });
    const desc = slackChannelDescriptor({ transport: fake.transport });
    const scope = memoryScope('studio', {
      [SLACK_SECRETS.BOT_TOKEN]: fakeBotToken('op-bot-token'),
      [SLACK_SECRETS.APP_TOKEN]: fakeAppToken('op-app-token'),
      [SLACK_SECRETS.NOTICE_DESTINATION]: noticeDest,
    });
    const channel = await desc.create(
      scope,
      { mode: 'socket' },
      {
        salt: 'salt-op',
        audience: () => 'operator_only',
        gate: openGate,
        limits: () => ({ idleMinutes: 30, messagesPerMinute: 20, sessionsPerDay: 10, connectionSessionsPerDay: 200 }),
        clock: { now: () => 1_700_000_000_000 },
        resolveContact: (id) => id,
        onError: () => {},
      },
    );

    const bus = createEventBus({ clock: { now: () => 1_700_000_000_000 } });
    const notices = createNoticeDispatcher({
      bus,
      channelsOf: (slug) =>
        slug === 'studio' ? { running: () => [{ id: 'channel.slack', instance: channel }] } : undefined,
      includeSummary: async () => false,
      warn: () => {},
    });

    const { host, sessions } = scriptedHost();
    const stop = new AbortController();
    const running = channel.run(host, stop.signal);
    await flushTicks();

    // A message is taken on another channel -> notice arrives once at the destination.
    bus.publish({
      type: 'session.ended',
      scopeId: 'studio',
      sessionId: 'sess_phone_1',
      channel: { id: 'channel.phone-twilio', kind: 'live' },
      data: { outcome: 'message_taken', endedBy: 'engine', durationMs: 1000, turns: 2 },
    });
    await notices.settled();
    expect(fake.deliveredIn(noticeDest)).toHaveLength(1);
    expect(fake.deliveredIn(noticeDest)[0]).toContain('A message was taken on channel.phone-twilio');

    // A stranger writes to the bot -> fixed line, no model call.
    await fake.sendMessage({ channel: 'D0STRANGER', user: 'U0STRANG1', text: 'Hello?' });
    await flushTicks();
    expect(fake.deliveredIn('D0STRANGER')).toEqual([TEXT_LINES.operatorOnly]);
    expect(sessions).toHaveLength(0);

    notices.close();
    stop.abort();
    await running;
    await channel.dispose();
  });
});
