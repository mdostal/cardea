// C4.89: Outbound gateway only (no route), exact documented intents, growing backoff on
// injected clock, and open sessions continue across two gateway closes.
import { describe, expect, it } from 'vitest';
import { DISCORD_GATEWAY_INTENTS } from '../../../../src/adapters/channel/chat-sdk/index.js';
import { discordChannelDescriptor } from '../../../../src/adapters/channel/discord/descriptor.js';
import { DISCORD_SECRETS } from '../../../../src/adapters/channel/discord/settings.js';
import { FakeDiscordHarness, fakeDiscordBotToken } from '../../../support/fake-discord.js';
import { openGate } from '../../../support/permits.js';
import { flushTicks, memoryScope, scriptedHost } from '../slack/_helpers.js';

describe('channel.discord connection', () => {
  it('connection and reconnect', async () => {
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

    const fake = new FakeDiscordHarness();
    const desc = discordChannelDescriptor({
      transport: fake.transport,
      timers,
      reconnectBaseMs: 500,
      reconnectMaxMs: 10_000,
    });

    // No public HTTP route is bound.
    expect(desc.routes).toEqual([]);

    const scope = memoryScope('studio', {
      [DISCORD_SECRETS.BOT_TOKEN]: fakeDiscordBotToken('reconn'),
    });
    const channel = await desc.create(
      scope,
      {},
      {
        salt: 'salt-discord-reconn',
        audience: () => 'guests',
        gate: openGate,
        limits: () => ({ idleMinutes: 30, messagesPerMinute: 20, sessionsPerDay: 10, connectionSessionsPerDay: 200 }),
        clock: { now: () => 1_700_000_000_000 },
        resolveContact: (id) => id,
        onError: () => {},
      },
    );
    expect('routeHandlers' in channel).toBe(false);

    const { host, sessions } = scriptedHost({ replies: ['Turn 1 reply', 'Turn 2 reply'] });
    const stop = new AbortController();
    const running = channel.run(host, stop.signal);
    await flushTicks();
    expect(channel.status()).toBe('running');

    // Exact documented set of intents was requested.
    expect(fake.requestedIntents[0]).toEqual([...DISCORD_GATEWAY_INTENTS]);
    expect(fake.requestedIntents[0]).toEqual(['DirectMessages', 'GuildMessages']);

    // Open a session before the gateway closes.
    await fake.sendMessage({ channelId: '200000000000000010', userId: '300000000000000010', text: 'First message' });
    await flushTicks();
    expect(sessions).toHaveLength(1);

    // Close the gateway twice in a row.
    fake.closeGateway('reset_1');
    await flushTicks();
    expect(channel.status()).toBe('reconnecting');
    fireNextTimer();
    await flushTicks();

    fake.closeGateway('reset_2');
    await flushTicks();
    expect(channel.status()).toBe('reconnecting');
    fireNextTimer();
    await flushTicks();

    // Delay grew on the injected clock.
    expect(delays).toEqual([500, 1000]);
    expect(fake.connectCount).toBe(3);
    expect(channel.status()).toBe('running');

    // Open session continues after reconnect.
    await fake.sendMessage({ channelId: '200000000000000010', userId: '300000000000000010', text: 'Second message' });
    await flushTicks();
    expect(sessions).toHaveLength(1);
    expect(sessions[0]?.turns).toEqual(['First message', 'Second message']);

    stop.abort();
    await running;
    await channel.dispose();
  });
});
