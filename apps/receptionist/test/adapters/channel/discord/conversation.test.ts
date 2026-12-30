// C4.91: Direct conversation with audience `guests` (record carries channel.discord),
// group mention gets only the fixed line, and `operator_only` delivers notices and gives
// strangers the fixed line with no model call.
import { describe, expect, it } from 'vitest';
import { discordChannelDescriptor } from '../../../../src/adapters/channel/discord/descriptor.js';
import { DISCORD_SECRETS } from '../../../../src/adapters/channel/discord/settings.js';
import { TEXT_LINES } from '../../../../src/channels/text/lines.js';
import { FakeDiscordHarness, fakeDiscordBotToken } from '../../../support/fake-discord.js';
import { openGate } from '../../../support/permits.js';
import { flushTicks, memoryScope, scriptedHost } from '../slack/_helpers.js';

describe('channel.discord conversation', () => {
  it('direct conversation, notices, nothing in groups', async () => {
    // 1. Audience `guests`: DM conversation + group mention fixed line + unmentioned group ignored.
    const fakeGuests = new FakeDiscordHarness();
    const descGuests = discordChannelDescriptor({ transport: fakeGuests.transport });
    const scopeGuests = memoryScope('studio', {
      [DISCORD_SECRETS.BOT_TOKEN]: fakeDiscordBotToken('conv-guests'),
    });

    const chGuests = await descGuests.create(
      scopeGuests,
      {},
      {
        salt: 'salt-conv-guests',
        audience: () => 'guests',
        gate: openGate,
        limits: () => ({ idleMinutes: 30, messagesPerMinute: 20, sessionsPerDay: 10, connectionSessionsPerDay: 200 }),
        clock: { now: () => 1_700_000_000_000 },
        resolveContact: (id) => id,
        onError: () => {},
      },
    );

    const { host: guestHost, sessions: guestSessions } = scriptedHost({
      onTurn: () => ({ reply: 'Hello! I have taken your message for the operator.', finish: true }),
    });
    const stopGuests = new AbortController();
    const runGuests = chGuests.run(guestHost, stopGuests.signal);
    await flushTicks();

    // Direct message -> full reply + channel id is channel.discord.
    expect(descGuests.id).toBe('channel.discord');
    await fakeGuests.sendMessage({
      channelId: '200000000000000031',
      channelType: 'dm',
      userId: '300000000000000031',
      text: 'Please tell the operator I called about Tuesday.',
    });
    await flushTicks();
    expect(fakeGuests.deliveredIn('200000000000000031')).toEqual([
      'Hello! I have taken your message for the operator.',
    ]);
    expect(guestSessions).toHaveLength(1);
    expect(guestSessions[0]?.finished).toBe('engine');

    // Guild channel unmentioned -> ignored completely.
    await fakeGuests.sendMessage({
      channelId: '200000000000000032',
      guildId: '500000000000000001',
      channelType: 'guild',
      userId: '300000000000000032',
      text: 'Random chatter in a shared channel',
      mention: false,
    });
    await flushTicks();
    expect(fakeGuests.deliveredIn('200000000000000032')).toEqual([]);
    expect(guestSessions).toHaveLength(1);

    // Guild channel mention -> fixed line only, no model session.
    await fakeGuests.sendMessage({
      channelId: '200000000000000032',
      guildId: '500000000000000001',
      channelType: 'guild',
      userId: '300000000000000032',
      text: `<@${fakeGuests.botUserId}> can you help?`,
      mention: true,
    });
    await flushTicks();
    expect(fakeGuests.deliveredIn('200000000000000032')).toEqual([TEXT_LINES.mention]);
    expect(guestSessions).toHaveLength(1);

    stopGuests.abort();
    await runGuests;
    await chGuests.dispose();

    // 2. Audience `operator_only`: notice arrives at destination, stranger gets fixed line with no model call.
    const noticeChannelId = '200000000000000099';
    const fakeOp = new FakeDiscordHarness({ noticeDestination: noticeChannelId });
    const descOp = discordChannelDescriptor({ transport: fakeOp.transport });
    const scopeOp = memoryScope('studio', {
      [DISCORD_SECRETS.BOT_TOKEN]: fakeDiscordBotToken('conv-op'),
      [DISCORD_SECRETS.NOTICE_DESTINATION]: noticeChannelId,
    });

    const chOp = await descOp.create(
      scopeOp,
      {},
      {
        salt: 'salt-conv-op',
        audience: () => 'operator_only',
        gate: openGate,
        limits: () => ({ idleMinutes: 30, messagesPerMinute: 20, sessionsPerDay: 10, connectionSessionsPerDay: 200 }),
        clock: { now: () => 1_700_000_000_000 },
        resolveContact: (id) => id,
        onError: () => {},
      },
    );

    const { host: opHost, sessions: opSessions } = scriptedHost({ replies: ['Should never be called'] });
    const stopOp = new AbortController();
    const runOp = chOp.run(opHost, stopOp.signal);
    await flushTicks();

    // Notice arrives at configured destination.
    await chOp.notify?.({ text: 'Message taken on channel.discord at 2026-12-14T00:00:00Z — /ui/messages' });
    expect(fakeOp.deliveredIn(noticeChannelId)).toEqual([
      'Message taken on channel.discord at 2026-12-14T00:00:00Z — /ui/messages',
    ]);

    // Stranger DM gets fixed line with zero model calls.
    await fakeOp.sendMessage({
      channelId: '200000000000000040',
      channelType: 'dm',
      userId: '300000000000000040',
      text: 'Hello, can I book a slot?',
    });
    await flushTicks();
    expect(fakeOp.deliveredIn('200000000000000040')).toEqual([TEXT_LINES.operatorOnly]);
    expect(opSessions).toHaveLength(0);

    stopOp.abort();
    await runOp;
    await chOp.dispose();
  });
});
