// The production path of `channel.slack` (PANT-2520): no injected transport, but Slack's own socket and
// Web API clients against Slack on loopback. The other Slack tests fake the transport above them, which
// is how a socket that connected and passed nothing on went unnoticed.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createChatSdkChannel } from '../../../../src/adapters/channel/chat-sdk/index.js';
import type { InboundEvent } from '../../../../src/contracts/index.js';
import { NotSentError } from '../../../../src/contracts/send-approvals.js';
import { fakeAppToken, fakeBotToken } from '../../../support/fake-slack.js';
import { fakeSlackServer } from '../../../support/fake-slack-server.js';
import { post } from '../../../support/permits.js';

const BOT = fakeBotToken('real-client-bot-token');
const APP = fakeAppToken('real-client-app-token');
const WAIT = { timeout: 20_000 };
const direct = (text: string, more: Record<string, unknown> = {}) => ({
  type: 'message',
  channel: 'D0EXAMPLE1',
  channel_type: 'im',
  user: 'U0PERSON1',
  text,
  ts: '1700000001.000001',
  ...more,
});

let close: (() => Promise<void>) | undefined;
afterEach(async () => {
  await close?.();
  close = undefined;
});

/** A socket-mode channel against a fresh Slack; retries wait on the test, not on a clock. */
async function listening() {
  const slack = await fakeSlackServer();
  const errors: unknown[] = [];
  const events: InboundEvent[] = [];
  const waits: { ms: number; go: () => void }[] = [];
  const { parts, status } = createChatSdkChannel({
    platform: 'slack',
    mode: 'socket',
    botToken: BOT,
    appToken: APP,
    apiUrl: slack.apiUrl,
    onError: (error) => void errors.push(error),
    timers: { setTimeout: (go, ms) => waits.push({ ms, go }), clearTimeout: () => {} },
  });
  const stop = new AbortController();
  const done = parts.listen(async (event) => void events.push(event), stop.signal);
  close = async () => {
    stop.abort();
    await done;
    await parts.dispose();
    await slack.close();
  };
  const running = () => vi.waitFor(() => expect(status()).toBe('running'), WAIT);
  return { slack, errors, events, waits, parts, status, stop, done, running };
}

describe('channel.slack over Slack’s own clients', () => {
  it('a message arrives over the socket and the reply goes out', async () => {
    const r = await listening();
    await r.running();
    expect(r.slack.calls[0]).toMatchObject({ method: 'apps.connections.open', token: APP });

    r.slack.send('Ev1', direct('Hello, may I leave a message?'));
    r.slack.send('Ev2', direct('I am the bot.', { user: 'U0BOTSELF' }));
    r.slack.send('Ev3', direct('A mention.', { channel: 'C0SHARED1', channel_type: 'channel', type: 'app_mention' }));
    await vi.waitFor(() => expect(r.events).toHaveLength(2), WAIT);
    expect(r.events[0]).toEqual({
      type: 'message',
      thread: { id: 'D0EXAMPLE1' },
      author: { id: 'T0EXAMPLE:U0PERSON1' },
      text: 'Hello, may I leave a message?',
      messageRef: '1700000001.000001',
      direct: true,
      attachments: 0,
    });
    expect(r.events[1]).toMatchObject({ direct: false, mention: true });
    // Slack is told that each was taken, or it would send them again.
    await vi.waitFor(() => expect(r.slack.acks).toEqual(['env-Ev1', 'env-Ev2', 'env-Ev3']), WAIT);

    // Text is text: nothing in it becomes a link, a mention of everybody, or markup.
    const sent = await post(r.parts, { id: 'D0EXAMPLE1' }, 'Thanks & <!channel> <https://example.com|bye>');
    expect(sent.messageRef).toMatch(/^1700000000\./);
    expect(r.slack.posted()).toMatchObject([
      {
        token: BOT,
        body: {
          channel: 'D0EXAMPLE1',
          text: 'Thanks &amp; &lt;!channel&gt; &lt;https://example.com|bye&gt;',
          mrkdwn: 'false',
          unfurl_links: 'false',
        },
      },
    ]);
    expect(r.errors).toEqual([]);
  });

  it('a dropped socket is reported and taken up again, and a refusal does not stop the process', async () => {
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      const r = await listening();
      await r.running();
      // The connection ends, and the next one is refused: Slack's client alone would reject into nothing.
      r.slack.refuse('invalid_auth');
      r.slack.drop();
      await vi.waitFor(() => expect(r.waits).toHaveLength(1), WAIT);
      expect(r.status()).toBe('reconnecting');
      r.waits[0]?.go();
      await vi.waitFor(() => expect(r.waits).toHaveLength(2), WAIT);
      expect(r.status()).toBe('reconnecting');
      expect(r.waits.map((wait) => wait.ms)).toEqual([1_000, 2_000]);
      expect(r.errors).toHaveLength(1);
      expect(String(r.errors[0])).toContain('invalid_auth');
      expect(String(r.errors[0])).not.toContain(APP);

      r.slack.refuse();
      r.waits[1]?.go();
      await r.running();
      r.slack.send('Ev4', direct('Are you back?'));
      await vi.waitFor(() => expect(r.events).toHaveLength(1), WAIT);

      // Stopping closes the socket and opens no other.
      const opened = r.slack.connections();
      r.stop.abort();
      await r.done;
      expect(r.status()).toBe('stopped');
      r.slack.drop();
      expect(r.slack.connections()).toBe(opened);
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });

  it('a post whose answer is lost is made once, and nobody can say whether it went out', async () => {
    const r = await listening();
    const sending = () => post(r.parts, { id: 'D0EXAMPLE1' }, 'Tuesday works.').catch((error: Error) => error);
    for (const answer of [
      'lost',
      { status: 503 },
      { error: 'internal_error' },
      // Not Slack's answer: a proxy on the way, or one cut off.
      { body: '<html>Please sign in</html>' },
      { body: '{"ok":tr' },
      { body: '' },
      { body: 'busy' },
      { body: '"busy"' },
      { body: '{"error":"busy"}' },
    ] as const) {
      r.slack.answerPost(answer);
      const end = await sending();
      expect(end).toBeInstanceOf(Error);
      expect(end).not.toBeInstanceOf(NotSentError);
    }
    expect(r.slack.posted()).toHaveLength(9);
  });

  it('a post refused for its rate goes again after the wait; any other refusal is surely not sent', async () => {
    const r = await listening();
    r.slack.answerPost({ retryAfter: 1 });
    await post(r.parts, { id: 'D0EXAMPLE1' }, 'Tuesday works.');
    expect(r.slack.posted()).toHaveLength(2);
    for (const answer of [{ retryAfter: 900 }, { error: 'channel_not_found' }]) {
      r.slack.answerPost(answer);
      await expect(post(r.parts, { id: 'D0EXAMPLE1' }, 'Again.')).rejects.toBeInstanceOf(NotSentError);
    }
    expect(r.slack.posted()).toHaveLength(4);
  });
});
