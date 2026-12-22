// A reply is heard in the meeting while it is still being made, and stops at once when somebody speaks.
import type { TtsAdapter } from '@cardea/conversation';
import { type Browser, chromium } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { mediaFor } from '../../../src/adapters/channel/meet-browser/google-meet.js';
import { installVoice, type meetPage } from '../../../src/adapters/channel/meet-browser/meet-page.js';
import { meetingClock } from '../../meetings/rig.js';
import { findChromium } from './chromium.js';

type MeetPage = ReturnType<typeof meetPage>;

function media(stream: TtsAdapter['stream']) {
  const left = new AbortController();
  const speak = vi.fn(async () => ({ audio: Buffer.from('whole'), format: 'wav' as const }));
  const fake = {
    pcm: vi.fn(async (_samples: Buffer) => {}),
    drained: vi.fn(async () => 250),
    play: vi.fn(async () => 900),
    stop: vi.fn(async () => undefined),
    capture: vi.fn(async () => true),
    read: vi.fn(async () => undefined),
  };
  const voice: TtsAdapter = { id: 'fake', formats: ['wav'], maxChars: 4000, speak, ...(stream ? { stream } : {}) };
  const made = mediaFor(
    fake as unknown as MeetPage,
    voice,
    meetingClock(0),
    async () => left.abort(),
    left.signal,
    vi.fn(async () => {}),
  );
  return { made, fake, speak };
}

describe('a streamed reply', () => {
  it('plays each piece as it comes and measures from the first sound', async () => {
    const { made, fake, speak } = media(async function* () {
      yield Buffer.from([1, 0]);
      yield Buffer.from([2, 0]);
    });
    const report = vi.fn();
    made.listen?.(() => true, report);
    await made.speak('Reply', 50);
    expect(fake.pcm.mock.calls).toEqual([[Buffer.from([1, 0])], [Buffer.from([2, 0])]]);
    expect(report).toHaveBeenCalledWith({ replyMs: 200 });
    expect(speak).not.toHaveBeenCalled();
    expect(fake.play).not.toHaveBeenCalled();
    await made.close();
  });

  it('says the finished audio when the stream gives nothing, and never both', async () => {
    const nothing = media(async function* (): AsyncGenerator<Uint8Array> {
      yield* [];
      throw new Error('refused');
    });
    await nothing.made.speak('Reply');
    expect(nothing.speak).toHaveBeenCalledOnce();
    expect(nothing.fake.play).toHaveBeenCalledOnce();

    const broken = media(async function* () {
      yield Buffer.from([1, 0]);
      throw new Error('lost');
    });
    await expect(broken.made.speak('Reply')).rejects.toThrow('Meet speech failed');
    expect(broken.speak).not.toHaveBeenCalled();
    await nothing.made.close();
    await broken.made.close();
  });

  it('takes no more pieces once somebody spoke', async () => {
    let more!: () => void;
    const { made, fake, speak } = media(async function* () {
      yield Buffer.from([1, 0]);
      await new Promise<void>((resolve) => {
        more = resolve;
      });
      yield Buffer.from([2, 0]);
    });
    const speaking = made.speak('Reply');
    await vi.waitFor(() => expect(more).toBeDefined());
    made.interrupt();
    more();
    await speaking;
    expect(fake.pcm).toHaveBeenCalledOnce();
    expect(fake.stop).toHaveBeenCalled();
    expect(speak).not.toHaveBeenCalled();
    await made.close();
  });
});

const browserPath = findChromium();
describe.skipIf(!browserPath)('the pieces in the page', () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await chromium.launch({
      executablePath: browserPath,
      headless: true,
      args: ['--autoplay-policy=no-user-gesture-required'],
    });
  }, 60_000);
  afterAll(() => browser?.close());

  it('waits for the last piece, and ends early when stopped', async () => {
    const page = await browser.newPage();
    await page.addInitScript(installVoice, undefined);
    await page.route('https://meet.google.com/**', (route) =>
      route.fulfill({ contentType: 'text/html', body: 'Meet' }),
    );
    await page.goto('https://meet.google.com/abc-defg-hij');
    const run = (stopAfter: number) =>
      page.evaluate(
        async ({ data, stopAfter }) => {
          // The page script's own object; its types stay in the page file.
          const voice = (globalThis as unknown as { cardeaVoice: Record<string, (x?: string) => Promise<number>> })
            .cardeaVoice;
          const from = performance.now();
          await voice.pcm?.(data);
          await voice.pcm?.(data);
          if (stopAfter) setTimeout(() => void voice.stop?.(), stopAfter);
          const began = await voice.drained?.();
          return { began: (began ?? Number.NaN) - from, took: performance.now() - from };
        },
        { data: Buffer.alloc(24_000).toString('base64'), stopAfter },
      );
    const whole = await run(0);
    expect(whole.took).toBeGreaterThanOrEqual(950);
    expect(whole.began).toBeGreaterThanOrEqual(0);
    expect(whole.began).toBeLessThan(whole.took - 900);
    expect((await run(200)).took).toBeLessThan(900);
    // Nothing queued: nothing to wait for.
    expect(await page.evaluate('cardeaVoice.drained()')).toBeUndefined();
    await page.close();
  }, 60_000);
});
