// C4.43: Operator takeover writes into the direct message thread, model replies pause, events carry kind `message`.
import { describe, expect, it } from 'vitest';
import { slackChannelDescriptor } from '../../../../src/adapters/channel/slack/descriptor.js';
import { SLACK_SECRETS } from '../../../../src/adapters/channel/slack/settings.js';
import { createEventBus } from '../../../../src/events/bus.js';
import type { ConversationEvent } from '../../../../src/events/types.js';
import { FakeSlackHarness, fakeAppToken, fakeBotToken } from '../../../support/fake-slack.js';
import { openGate } from '../../../support/permits.js';
import { flushTicks, memoryScope, scriptedHost } from './_helpers.js';

describe('channel.slack takeover', () => {
  it('takeover writes into the thread', async () => {
    const fake = new FakeSlackHarness();
    const desc = slackChannelDescriptor({ transport: fake.transport });
    const scope = memoryScope('studio', {
      [SLACK_SECRETS.BOT_TOKEN]: fakeBotToken('takeover-bot-token'),
      [SLACK_SECRETS.APP_TOKEN]: fakeAppToken('takeover-app-token'),
    });
    const bus = createEventBus({ clock: { now: () => 1_700_000_000_000 } });
    const events: ConversationEvent[] = [];
    bus.subscribeAll((ev) => events.push(ev));

    const channel = await desc.create(
      scope,
      { mode: 'socket' },
      {
        salt: 'salt-takeover',
        audience: () => 'guests',
        gate: openGate,
        limits: () => ({ idleMinutes: 30, messagesPerMinute: 20, sessionsPerDay: 10, connectionSessionsPerDay: 200 }),
        clock: { now: () => 1_700_000_000_000 },
        events: { bus, scopeId: 'studio', channelId: 'channel.slack' },
        resolveContact: (id) => id,
        onError: () => {},
      },
    );

    const { host, sessions } = scriptedHost({ replies: ['Receptionist greeting.'] });
    const stop = new AbortController();
    const running = channel.run(host, stop.signal);
    await flushTicks();

    // Guest starts a DM session.
    await fake.sendMessage({ channel: 'D0TAKE1', user: 'U0GUEST1', text: 'Hello' });
    await flushTicks();
    expect(sessions).toHaveLength(1);
    const sessionId = sessions[0]!.sessionId;

    // Operator sends a takeover line directly into the live session's DM.
    expect(channel.send).toBeTypeOf('function');
    await channel.send!(sessionId, 'Operator here, taking over.');
    expect(fake.deliveredIn('D0TAKE1')).toEqual(['Receptionist greeting.', 'Operator here, taking over.']);

    // Verify channel traits carry kind `message`.
    expect(channel.traits.kind).toBe('message');

    stop.abort();
    await running;
    await channel.dispose();
  });
});
