// C4.82: the channel polls and binds no route; a dropped connection is taken up again with a delay
// that grows on the injected clock, open sessions go on, and an update sent twice is one turn.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createChatSdkChannel } from '../../../../src/adapters/channel/chat-sdk/index.js';
import { telegramChannelDescriptor } from '../../../../src/adapters/channel/telegram/descriptor.js';
import { TELEGRAM_SECRETS } from '../../../../src/adapters/channel/telegram/settings.js';
import type { InboundEvent } from '../../../../src/contracts/index.js';
import { FAKE_BOT, FakeTelegram, fakeTelegramToken } from '../../../support/fake-telegram.js';
import { post } from '../../../support/permits.js';
import { flushTicks, memoryScope } from '../slack/_helpers.js';
import { type TelegramRig, telegramRig } from './rig.js';

let rig: TelegramRig | undefined;
afterEach(async () => {
  vi.unstubAllGlobals();
  await rig?.close();
  rig = undefined;
});

const PERSON = { id: 7_000_011 };

describe('channel.telegram connection', () => {
  it('connection and reconnect', async () => {
    // No route, whatever the settings: there is nothing to bind and nothing to reach from outside.
    const descriptor = telegramChannelDescriptor({ transport: new FakeTelegram().transport });
    expect(descriptor.routes ?? []).toEqual([]);
    const made = await descriptor.create(
      memoryScope('studio', { [TELEGRAM_SECRETS.BOT_TOKEN]: fakeTelegramToken() }),
      {},
    );
    expect(made).not.toHaveProperty('routeHandlers');
    expect(made.status()).toBe('stopped');
    await made.dispose();

    let n = 0;
    rig = await telegramRig({ answer: () => ({ say: `Reply ${++n}.`, action: null }) });
    const r = rig;
    // It knows who it is, undoes a webhook set elsewhere, then polls: at once the first time, and
    // waiting for messages after that.
    expect(r.fake.calls.slice(0, 1).map((call) => call.method)).toEqual(['getMe']);
    expect(r.fake.calls.find((call) => call.method === 'deleteWebhook')?.payload).toEqual({
      drop_pending_updates: false,
    });
    expect(r.fake.polls).toEqual([0, 30]);
    expect(r.status()).toBe('running');
    const first = await r.say(PERSON, 'Hello, a first line.');
    expect(r.fake.delivered(PERSON.id)).toEqual(['Reply 1.']);

    // Two drops in a row: the second wait is twice the first, and both are the injected clock's.
    r.fake.drop(2);
    await r.settle();
    expect(r.status()).toBe('reconnecting');
    const polled = () => r.fake.calls.filter((call) => call.method === 'getUpdates').length;
    const before = polled();
    r.time.elapse(999);
    await r.settle();
    expect(polled()).toBe(before);
    r.time.elapse(1);
    await r.settle();
    expect(polled()).toBe(before + 1);
    expect(r.status()).toBe('reconnecting');
    r.time.elapse(1_999);
    await r.settle();
    expect(polled()).toBe(before + 1);
    r.time.elapse(1);
    await r.settle();
    expect(r.status()).toBe('running');
    expect(r.dropped).toHaveLength(2);
    // The poll after a drop does not wait, so the channel is not shown as running before it is.
    expect(r.fake.polls.slice(-2)).toEqual([0, 30]);

    // The same session goes on, and the platform's second copy of an update is not a second turn.
    const second = await r.say(PERSON, 'And a second line.');
    await r.fake.redeliver(second);
    await r.fake.redeliver(first);
    await r.settle();
    expect(r.fake.delivered(PERSON.id)).toEqual(['Reply 1.', 'Reply 2.']);
    expect(r.ofType('session.started')).toHaveLength(1);
    expect(r.model.requests).toHaveLength(2);
    expect(r.errors).toEqual([]);

    // Stopped is stopped: no poll follows.
    await r.close();
    const stoppedAt = r.fake.calls.length;
    r.time.elapse(60_000);
    await flushTicks();
    expect(r.fake.calls).toHaveLength(stoppedAt);
    expect(r.status()).toBe('stopped');
  });

  it('speaks the Bot API over the SDK, not only over the fake', async () => {
    // Everything but the socket: the SDK's own request and answer handling, over a stubbed `fetch`.
    const requests: { url: string; body: Record<string, unknown> }[] = [];
    let update: unknown[] = [
      { update_id: 1, message: { message_id: 10, from: PERSON, chat: { id: PERSON.id, type: 'private' }, text: 'Hi' } },
    ];
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      const method = url.split('/').at(-1);
      requests.push({ url, body: JSON.parse(String(init.body)) as Record<string, unknown> });
      const answer = (result: unknown) => new Response(JSON.stringify({ ok: true, result }));
      if (method === 'getMe') return answer(FAKE_BOT);
      if (method === 'sendMessage') return answer({ message_id: 11 });
      if (method !== 'getUpdates') return answer(true);
      if (update.length === 0) {
        await new Promise((_, reject) => init.signal?.addEventListener('abort', () => reject(init.signal?.reason)));
      }
      const batch = update;
      update = [];
      return answer(batch);
    });
    const token = fakeTelegramToken();
    const { parts, status } = createChatSdkChannel({ platform: 'telegram', botToken: token });
    const stop = new AbortController();
    const events: InboundEvent[] = [];
    const listening = parts.listen(async (event) => void events.push(event), stop.signal);
    await vi.waitFor(() => expect(events).toHaveLength(1), 10_000);
    expect(status()).toBe('running');
    expect(events[0]).toEqual({
      type: 'message',
      thread: { id: String(PERSON.id) },
      author: { id: String(PERSON.id) },
      text: 'Hi',
      messageRef: '10',
      direct: true,
      attachments: 0,
    });
    // Text goes out as it is: no markup mode is named, so nothing in it can be read as markup.
    expect(await post(parts, { id: String(PERSON.id) }, '*not bold* <b>x</b>')).toEqual({ messageRef: '11' });
    expect(requests.at(-1)).toEqual({
      url: `https://api.telegram.org/bot${token}/sendMessage`,
      body: {
        chat_id: String(PERSON.id),
        text: '*not bold* <b>x</b>',
        link_preview_options: { is_disabled: true },
      },
    });
    stop.abort();
    await listening;
    await parts.dispose();
  });

  it('waits out a rate limit the platform names, and no longer one', async () => {
    const refusals = [2, 2];
    let sent = 0;
    const waits: number[] = [];
    const { parts } = createChatSdkChannel({
      platform: 'telegram',
      botToken: fakeTelegramToken(),
      timers: {
        setTimeout: (fn, ms) => {
          waits.push(ms);
          queueMicrotask(fn);
          return 0;
        },
        clearTimeout: () => {},
      },
      transport: {
        async call() {
          const retryAfter = refusals.shift();
          if (retryAfter !== undefined) throw Object.assign(new Error('Too Many Requests'), { retryAfter });
          return { message_id: ++sent };
        },
      },
    });
    expect(await post(parts, { id: '7000011' }, 'Hello')).toEqual({ messageRef: '1' });
    expect(waits).toEqual([2_000, 2_000]);
    refusals.push(600);
    await expect(post(parts, { id: '7000011' }, 'Hello')).rejects.toThrow('Too Many Requests');
    expect(waits).toHaveLength(2);
    await parts.dispose();
  });
});
