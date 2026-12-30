// C4.86: with every call failing and naming the token, as a failed request to the Bot API would, the
// token is in no error, event, note, log line or database file, nor is the account notices go to.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createChatSdkChannel } from '../../../../src/adapters/channel/chat-sdk/index.js';
import { fakeTelegramToken } from '../../../support/fake-telegram.js';
import { post } from '../../../support/permits.js';
import { NOTICES_TO, type TelegramRig, telegramRig } from './rig.js';

let rig: TelegramRig | undefined;
afterEach(async () => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  await rig?.close();
  rig = undefined;
});

const SECRET_HALF = 'super-secret-half-that-never-leaves-1234';
const token = fakeTelegramToken(SECRET_HALF);
const PERSON = { id: 7_000_041 };

/** An error, all the way down: its message, stack, cause and own fields. */
const everything = (error: unknown): string =>
  error instanceof Error
    ? [error.message, error.stack, everything(error.cause), JSON.stringify(error)].join('\n')
    : String(error);

describe('channel.telegram secrets isolation', () => {
  it('the token never leaves the secret store', async () => {
    const printed: string[] = [];
    for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const) {
      vi.spyOn(console, method).mockImplementation((...args) => void printed.push(args.map(everything).join(' ')));
    }
    const failure = (what: string) => new Error(`${what} https://api.telegram.org/bot${token}/x to ${NOTICES_TO}`);

    // Deliver and notify fail in a live conversation; the poll is dropped with the same kind of error.
    rig = await telegramRig({ token, fake: { fail: { sendMessage: failure('send') } } });
    const r = rig;
    await r.say(PERSON, 'Hello, please take a message.');
    const refused = await r.channel.notify?.({ text: 'A notice.' }).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(Error);
    expect(r.errors.length).toBeGreaterThan(0);
    r.time.elapse(30 * 60_000);
    await r.settle();
    expect(await r.calls()).toHaveLength(1);

    // Connect fails: the same token, and nothing the platform was asked gets through.
    const failed: unknown[] = [];
    const listenWith = async (transport: Parameters<typeof createChatSdkChannel>[0] & { platform: 'telegram' }) => {
      const before = failed.length;
      const { parts } = createChatSdkChannel(transport);
      const stop = new AbortController();
      const listening = parts.listen(async () => {}, stop.signal);
      await vi.waitFor(() => expect(failed.length).toBeGreaterThan(before), 10_000);
      stop.abort();
      await listening;
      await post(parts, { id: '1' }, 'Hello').catch((error: unknown) => failed.push(error));
      await parts.dispose();
    };
    const common = {
      platform: 'telegram',
      botToken: token,
      noticeDestination: NOTICES_TO,
      onError: (e: unknown) => void failed.push(e),
    } as const;
    await listenWith({
      ...common,
      transport: {
        async call(method) {
          throw failure(method);
        },
      },
    });
    // The same over the SDK's own HTTP, whose request address holds the token.
    vi.stubGlobal('fetch', async (url: string) => {
      throw new TypeError('fetch failed', { cause: new Error(`connect ECONNREFUSED ${url}`) });
    });
    await listenWith(common);
    vi.stubGlobal('fetch', async (url: string) => Response.json({ ok: false, error_code: 401, description: url }));
    await listenWith(common);

    const stored = readdirSync(r.home, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => readFileSync(join(entry.parentPath, entry.name)).toString('latin1'));
    expect(stored.join('')).toContain('please take a message');
    const all = [
      ...[refused, ...r.errors, ...r.dropped, ...failed].map(everything),
      ...printed,
      ...stored,
      JSON.stringify([r.events, r.notes, r.timeline, await r.calls()]),
    ].join('\n');
    expect(all).toContain('[REDACTED]');
    expect(all).not.toContain(token);
    expect(all).not.toContain(SECRET_HALF);
    expect(all).not.toContain(NOTICES_TO);
  });
});
