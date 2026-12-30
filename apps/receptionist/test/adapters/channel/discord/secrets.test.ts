// C4.93: Full run with errors injected in connect, deliver and notify — the token never
// appears in logs, events, records or error messages.
import { describe, expect, it } from 'vitest';
import { createChatSdkChannel } from '../../../../src/adapters/channel/chat-sdk/index.js';
import { discordChannelDescriptor } from '../../../../src/adapters/channel/discord/descriptor.js';
import { DISCORD_SECRETS } from '../../../../src/adapters/channel/discord/settings.js';
import { FakeDiscordHarness, fakeDiscordBotToken } from '../../../support/fake-discord.js';
import { openGate, post } from '../../../support/permits.js';
import { flushTicks, memoryScope, scriptedHost } from '../slack/_helpers.js';

describe('channel.discord secrets', () => {
  it('the token never leaves the secret store', async () => {
    const token = fakeDiscordBotToken('secret-scan-99');
    const noticeDest = '200000000000000088';
    const captured: string[] = [];

    // 1. Injected connect error carrying the raw token.
    const fakeConnectErr = new FakeDiscordHarness({
      failConnect: new Error(`gateway auth failed with token ${token}`),
    });
    const descConnect = discordChannelDescriptor({
      transport: fakeConnectErr.transport,
      reconnectBaseMs: 10_000,
    });
    const scope = memoryScope('studio', {
      [DISCORD_SECRETS.BOT_TOKEN]: token,
      [DISCORD_SECRETS.NOTICE_DESTINATION]: noticeDest,
    });
    const chConnect = await descConnect.create(
      scope,
      {},
      {
        salt: 'salt-sec',
        audience: () => 'guests',
        gate: openGate,
        limits: () => ({ idleMinutes: 30, messagesPerMinute: 20, sessionsPerDay: 10, connectionSessionsPerDay: 200 }),
        clock: { now: () => 1_700_000_000_000 },
        resolveContact: (id) => id,
        onError: (err) => {
          captured.push(err instanceof Error ? err.message : String(err));
        },
      },
    );
    const { host } = scriptedHost({ replies: ['hi'] });
    const stop1 = new AbortController();
    const run1 = chConnect.run(host, stop1.signal);
    await flushTicks();
    stop1.abort();
    await run1;
    await chConnect.dispose();

    // 2. Injected deliver and notify errors carrying the raw token and notice destination.
    const fakeOpErr = new FakeDiscordHarness({
      noticeDestination: noticeDest,
      failDeliver: new Error(`deliver rejected for ${token}`),
      failNotify: new Error(`notify failed for ${token} to ${noticeDest}`),
    });
    const { parts } = createChatSdkChannel({
      platform: 'discord',
      botToken: token,
      noticeDestination: noticeDest,
      transport: fakeOpErr.transport,
    });

    try {
      await post(parts, { id: '200000000000000077' }, 'hello');
    } catch (err) {
      captured.push(err instanceof Error ? err.message : String(err));
    }

    try {
      await parts.notify?.({ text: 'notice' });
    } catch (err) {
      captured.push(err instanceof Error ? err.message : String(err));
    }

    await parts.dispose();

    expect(captured.length).toBeGreaterThanOrEqual(3);
    for (const msg of captured) {
      expect(msg).not.toContain(token);
      expect(msg).toContain('[REDACTED]');
    }
  });
});
