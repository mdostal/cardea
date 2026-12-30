// The production path of `channel.discord`: no injected transport, but the SDK's HTTP client and the
// real gateway connection against Discord on loopback. The other Discord tests fake the transport above
// them, so nothing there would notice a connection that opens and passes nothing on.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createChatSdkChannel } from '../../../../src/adapters/channel/chat-sdk/index.js';
import type { InboundEvent } from '../../../../src/contracts/index.js';
import { NotSentError } from '../../../../src/contracts/send-approvals.js';
import { fakeDiscordBotToken } from '../../../support/fake-discord.js';
import { BOT_ID, fakeDiscordServer } from '../../../support/fake-discord-server.js';
import { post } from '../../../support/permits.js';

const TOKEN = fakeDiscordBotToken('real-client');
const WAIT = { timeout: 20_000 };
const DM = '200000000000000001';
const PERSON = { id: '300000000000000001', username: 'someone' };
const message = (id: string, content: string, more: Record<string, unknown> = {}) => ({
  id,
  channel_id: DM,
  type: 0,
  author: PERSON,
  content,
  edited_timestamp: null,
  mentions: [],
  attachments: [],
  ...more,
});

let close: (() => Promise<void>) | undefined;
afterEach(async () => {
  await close?.();
  close = undefined;
});

/** A channel against a fresh Discord; retries wait on the test, not on a clock. */
async function listening(server: Parameters<typeof fakeDiscordServer>[0] = {}, before?: (d: Discord) => void) {
  const discord = await fakeDiscordServer(server);
  before?.(discord);
  const errors: unknown[] = [];
  const events: InboundEvent[] = [];
  const waits: { ms: number; go: () => void }[] = [];
  const { parts, status } = createChatSdkChannel({
    platform: 'discord',
    botToken: TOKEN,
    apiUrl: discord.apiUrl,
    clock: { now: () => 0 },
    onError: (error) => void errors.push(error),
    timers: { setTimeout: (go, ms) => waits.push({ ms, go }), clearTimeout: () => {} },
  });
  const stop = new AbortController();
  const done = parts.listen(async (event) => void events.push(event), stop.signal);
  close = async () => {
    stop.abort();
    await done;
    await parts.dispose();
    await discord.close();
  };
  const running = () => vi.waitFor(() => expect(status()).toBe('running'), WAIT);
  const waiting = (count: number) => vi.waitFor(() => expect(waits).toHaveLength(count), WAIT);
  const arrived = (count: number) => vi.waitFor(() => expect(events).toHaveLength(count), WAIT);
  return { discord, errors, events, waits, parts, status, stop, done, running, waiting, arrived };
}
type Discord = Awaited<ReturnType<typeof fakeDiscordServer>>;

describe('channel.discord over a real connection', () => {
  it('a direct message arrives and the reply goes out', async () => {
    const r = await listening();
    await r.running();
    expect(r.discord.calls[0]).toMatchObject({ path: '/gateway/bot', authorization: `Bot ${TOKEN}` });
    // Direct messages (1 << 12) and messages in servers (1 << 9), and nothing that needs Discord's leave.
    expect(r.discord.said()).toMatchObject([{ op: 2, d: { token: TOKEN, intents: 4608 } }]);

    r.discord.dispatch('MESSAGE_CREATE', message('1', 'Hello, may I leave a message?'));
    r.discord.dispatch('MESSAGE_CREATE', message('2', 'I am the bot.', { author: { id: BOT_ID, bot: true } }));
    r.discord.dispatch('MESSAGE_CREATE', message('3', '', { type: 7 }));
    r.discord.dispatch(
      'MESSAGE_CREATE',
      message('4', `<@${BOT_ID}> hello`, { guild_id: '5', channel_id: '6', mentions: [{ id: BOT_ID }] }),
    );
    await r.arrived(2);
    expect(r.events).toEqual([
      {
        type: 'message',
        thread: { id: DM },
        author: { id: PERSON.id },
        text: 'Hello, may I leave a message?',
        messageRef: '1',
        direct: true,
        attachments: 0,
      },
      expect.objectContaining({ messageRef: '4', direct: false, mention: true }),
    ]);

    // Discord's own look-up of a link is not an edit; a person's edit brings the new text.
    r.discord.dispatch('MESSAGE_UPDATE', message('1', 'Hello, may I leave a message?'));
    r.discord.dispatch('MESSAGE_UPDATE', message('0', 'From last week.', { edited_timestamp: '2026-01-01' }));
    r.discord.dispatch('MESSAGE_UPDATE', message('1', 'Hello, please call me.', { edited_timestamp: '2026-01-01' }));
    r.discord.dispatch('MESSAGE_DELETE', { id: '1', channel_id: DM });
    await r.arrived(5);
    expect(r.events.slice(2)).toMatchObject([
      { type: 'edited', messageRef: '1' },
      { type: 'message', messageRef: '1', text: 'Hello, please call me.' },
      { type: 'deleted', messageRef: '1' },
    ]);

    // Refused once for its rate, then sent. Nobody is called by a name in it, and no link is previewed.
    r.discord.answerOnce(429, { message: 'rate limited', retry_after: 0.01 });
    const sentMessage = await post(r.parts, { id: DM }, 'Thanks, @everyone.');
    expect(sentMessage.messageRef).toMatch(/^9000/);
    expect(r.discord.posted()).toHaveLength(2);
    expect(r.discord.posted()[1]).toMatchObject({
      method: 'POST',
      path: `/channels/${DM}/messages`,
      body: { content: 'Thanks, @everyone.', allowed_mentions: { parse: [] }, flags: 4 },
    });
    r.discord.answerOnce(403, { message: 'Cannot send messages to this user', code: 50007 });
    await expect(post(r.parts, { id: DM }, 'Anyone?')).rejects.toThrow(/403/);
    expect(r.errors).toEqual([]);

    // A notice goes to an account number: Discord opens the conversation with it, once.
    r.discord.answerOnce(404, { message: 'Unknown Channel', code: 10003 });
    r.discord.answerOnce(200, { id: '200000000000000002' });
    await post(r.parts, { id: PERSON.id }, 'One new message.');
    await post(r.parts, { id: PERSON.id }, 'Another.');
    expect(r.discord.calls.slice(-4).map(({ path }) => path)).toEqual([
      `/channels/${PERSON.id}/messages`,
      '/users/@me/channels',
      '/channels/200000000000000002/messages',
      '/channels/200000000000000002/messages',
    ]);
  });

  it('a dropped connection is taken up where it was, and a lost session starts a new one', async () => {
    const r = await listening();
    await r.running();
    r.discord.dispatch('MESSAGE_CREATE', message('1', 'First.'));
    await r.arrived(1);

    r.discord.drop();
    await r.waiting(1);
    expect(r.status()).toBe('reconnecting');
    r.waits[0]?.go();
    await r.running();
    expect(r.discord.said()[1]).toEqual({ op: 6, d: { token: TOKEN, session_id: 'session-1', seq: 2 } });
    // Discord replays what it may have sent already: it is one message, not two.
    r.discord.dispatch('MESSAGE_CREATE', message('1', 'First.'));
    r.discord.dispatch('MESSAGE_CREATE', message('2', 'Sent meanwhile.'));
    await r.arrived(2);

    r.discord.forgetSessions();
    r.discord.send(7);
    await r.waiting(2);
    r.waits[1]?.go();
    await r.waiting(3);
    r.waits[2]?.go();
    await r.running();
    expect(r.discord.said().map(({ op }) => op)).toEqual([2, 6, 6, 2]);
    expect(r.waits.map(({ ms }) => ms)).toEqual([1_000, 1_000, 2_000]);

    r.stop.abort();
    await r.done;
    expect(r.status()).toBe('stopped');
  });

  it('a refused token is named to the operator, is not in the report, and is tried ever more slowly', async () => {
    const r = await listening({}, (discord) => discord.refuse(4_004));
    for (let n = 1; n <= 3; n += 1) {
      await r.waiting(n);
      expect(r.status()).toBe('reconnecting');
      r.waits[n - 1]?.go();
    }
    await r.waiting(4);
    expect(r.waits.map(({ ms }) => ms)).toEqual([1_000, 2_000, 4_000, 8_000]);
    expect(String(r.errors[0])).toContain('Discord refused the bot token');
    expect(r.errors.join('\n')).not.toContain(TOKEN);

    // Out of new sessions for today: asking for one more would cost the bot its token.
    r.discord.refuse();
    r.discord.limit.remaining = 0;
    const tried = r.discord.said().length;
    r.waits[3]?.go();
    await r.waiting(5);
    expect(String(r.errors.at(-1))).toContain('no new connection of this bot for 60 minutes');
    expect(r.discord.said()).toHaveLength(tried);
  });

  it('a connection that no longer answers is given up', async () => {
    const r = await listening({ heartbeatMs: 20, acks: false });
    await r.waiting(1);
    expect(r.discord.heartbeats().length).toBeGreaterThan(0);
    expect(r.status()).toBe('reconnecting');
  });

  it('a refusal by its status is surely not sent; a failure of Discord’s own is not known', async () => {
    const r = await listening();
    await r.running();
    const sending = () => post(r.parts, { id: DM }, 'Anyone?').catch((error: Error) => error);
    for (const [status, body] of [
      [403, { message: 'Cannot send messages to this user', code: 50007 }],
      [400, { message: 'Invalid Form Body', code: 50035 }],
      [429, { message: 'rate limited', retry_after: 900 }],
    ] as const) {
      r.discord.answerOnce(status, body);
      expect(await sending(), String(status)).toBeInstanceOf(NotSentError);
    }
    for (const status of [500, 502, 408]) {
      r.discord.answerOnce(status, { message: 'Internal' });
      expect(await sending(), String(status)).not.toBeInstanceOf(NotSentError);
    }
    // The conversation could not be opened: nothing was posted, whatever the reason.
    r.discord.answerOnce(404, { message: 'Unknown Channel', code: 10003 });
    r.discord.answerOnce(500, { message: 'Internal' });
    expect(await sending()).toBeInstanceOf(NotSentError);
    expect(r.discord.posted()).toHaveLength(7);
  });
});
