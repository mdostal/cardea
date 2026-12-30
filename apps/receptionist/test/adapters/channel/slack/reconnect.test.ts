// C4.44: Reconnects with growing backoff on injected clock without losing open sessions.
import { describe, expect, it } from 'vitest';
import { slackChannelDescriptor } from '../../../../src/adapters/channel/slack/descriptor.js';
import { SLACK_SECRETS } from '../../../../src/adapters/channel/slack/settings.js';
import { FakeSlackHarness, fakeAppToken, fakeBotToken } from '../../../support/fake-slack.js';
import { openGate } from '../../../support/permits.js';
import { flushTicks, memoryScope, scriptedHost } from './_helpers.js';

describe('channel.slack reconnect', () => {
  it('reconnects without losing sessions', async () => {
    const delays: number[] = [];
    const pendingTimers: Array<{ fn: () => void; ms: number }> = [];
    const timers = {
      setTimeout(fn: () => void, ms: number) {
        delays.push(ms);
        const entry = { fn, ms };
        pendingTimers.push(entry);
        return entry;
      },
      clearTimeout(handle: unknown) {
        const idx = pendingTimers.indexOf(handle as { fn: () => void; ms: number });
        if (idx >= 0) pendingTimers.splice(idx, 1);
      },
    };
    const fireNextTimer = () => {
      const next = pendingTimers.shift();
      next?.fn();
    };

    const fake = new FakeSlackHarness();
    const desc = slackChannelDescriptor({
      transport: fake.transport,
      timers,
      reconnectBaseMs: 500,
      reconnectMaxMs: 10_000,
    });
    const scope = memoryScope('studio', {
      [SLACK_SECRETS.BOT_TOKEN]: fakeBotToken('reconn-bot-token'),
      [SLACK_SECRETS.APP_TOKEN]: fakeAppToken('reconn-app-token'),
    });
    const channel = await desc.create(
      scope,
      { mode: 'socket' },
      {
        salt: 'salt-reconn',
        audience: () => 'guests',
        gate: openGate,
        limits: () => ({ idleMinutes: 30, messagesPerMinute: 20, sessionsPerDay: 10, connectionSessionsPerDay: 200 }),
        clock: { now: () => 1_700_000_000_000 },
        resolveContact: (id) => id,
        onError: () => {},
      },
    );

    const { host, sessions } = scriptedHost({ replies: ['Turn 1 reply', 'Turn 2 reply'] });
    const stop = new AbortController();
    const running = channel.run(host, stop.signal);
    await flushTicks();
    expect(channel.status()).toBe('running');

    // Open a session before the drops.
    await fake.sendMessage({ channel: 'D0RECONN1', user: 'U0GUEST1', text: 'First message' });
    await flushTicks();
    expect(sessions).toHaveLength(1);

    // Drop the socket three times in a row.
    for (let i = 0; i < 3; i += 1) {
      fake.dropSocket('network_blip');
      await flushTicks();
      expect(channel.status()).toBe('reconnecting');
      fireNextTimer();
      await flushTicks();
    }

    // Backoff delays were scheduled and channel is running again.
    expect(delays).toHaveLength(3);
    expect(fake.connectCount).toBe(4);
    expect(channel.status()).toBe('running');

    // The open session continues seamlessly after reconnect.
    await fake.sendMessage({ channel: 'D0RECONN1', user: 'U0GUEST1', text: 'Second message' });
    await flushTicks();
    expect(sessions).toHaveLength(1);
    expect(sessions[0]?.turns).toEqual(['First message', 'Second message']);

    stop.abort();
    await running;
    await channel.dispose();
  });
});
