// S20.10, S20.11 (s20-voice-listen): the operator hears the character's voice live. The meeting page
// records what the character says (Opus in WebM, 500 ms chunks) and hands it over the page bridge;
// live media relays it in memory to the operator listener's voice route, and nothing is written.
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type Browser, chromium, type Page } from 'playwright-core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { installVoice, voiceCopyBytes } from '../../src/adapters/channel/meet-browser/meet-page.js';
import { createEventBus, type NewConversationEvent } from '../../src/events/index.js';
import { LIVE_VOICE_ROUTE, liveMediaMount } from '../../src/http/live-media.js';
import { createOperatorServer } from '../../src/http/operator.js';
import { createLiveMedia, type LiveMedia, VOICE_CONTENT_TYPE } from '../../src/live-media/index.js';
import { findChromium } from '../adapters/meet-browser/chromium.js';
import { captureLogger } from '../http/support.js';

const TOKEN = 'voice-relay-test-token-placeholder';
const SCOPE = 'rc-voice';
const CHANNEL = { id: 'channel.meet-browser', kind: 'live' as const };
const clock = { now: () => Date.now() };

const started = (sessionId: string): NewConversationEvent => ({
  scopeId: SCOPE,
  sessionId,
  channel: CHANNEL,
  type: 'session.started',
  data: { contactId: 'ct_0123456789abcdef01234567', assurance: 'claimed', mode: 'screen', controls: [] },
});
const ended = (sessionId: string): NewConversationEvent => ({
  scopeId: SCOPE,
  sessionId,
  channel: CHANNEL,
  type: 'session.ended',
  data: { outcome: 'ended', why: 'completed', endedBy: 'engine', durationMs: 1000, turns: 1 },
});

const EBML = [0x1a, 0x45, 0xdf, 0xa3];
const CLUSTER = [0x1f, 0x43, 0xb6, 0x75];
const ebml = (rest: number[]) => Uint8Array.from([...EBML, 0x9f, 0x42, 0x86, 0x81, 0x01, ...rest]);
const cluster = (rest: number[]) => Uint8Array.from([...CLUSTER, ...rest]);

/** The operator listener with the voice route, on a real port. */
async function operatorListener(media: LiveMedia) {
  const server = createOperatorServer({
    version: 'test',
    host: '127.0.0.1',
    port: 0,
    logger: captureLogger().log,
    api: { readToken: async () => TOKEN, listReceptionists: async () => [] },
    liveMedia: liveMediaMount({ media }),
  });
  await server.listen({ host: '127.0.0.1', port: 0 });
  const address = server.server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  const url = (sessionId: string) => `http://127.0.0.1:${port}${LIVE_VOICE_ROUTE.replace(':session', sessionId)}`;
  return { server, url };
}

/** Reads a streamed body, noting when each piece came, until it ends. */
function reader(body: ReadableStream<Uint8Array>) {
  const pieces: { at: number; bytes: Uint8Array }[] = [];
  const read = body.getReader();
  const done = (async () => {
    for (;;) {
      const next = await read.read();
      if (next.done) return;
      pieces.push({ at: performance.timeOrigin + performance.now(), bytes: next.value });
    }
  })();
  return { pieces, done, cancel: () => read.cancel().catch(() => {}) };
}

const until = async (check: () => boolean, ms: number) => {
  const end = performance.now() + ms;
  while (!check()) {
    if (performance.now() > end) throw new Error('timed out');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
};

/** `work`, or a failure naming `what` after `ms`: a stalled step says which one it was, not just the test's timeout. */
const within = <T>(what: string, ms: number, work: Promise<T>) => {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} took longer than ${ms} ms`)), ms);
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
};

describe('the voice relay, without a browser', () => {
  it('gives a late listener the header and the cluster in progress, then live chunks', () => {
    const bus = createEventBus({ clock });
    const media = createLiveMedia({ bus, clock });
    const seat = media.openVoice(SCOPE, CHANNEL.id);
    bus.publish(started('s-late'));
    const head = ebml([0xaa]);
    expect(seat.chunk(Uint8Array.from([...head, ...cluster([1, 2])]))).toBe(true);
    seat.chunk(Uint8Array.from([3, 4]));
    const heard: number[][] = [];
    const stop = media.voice('s-late')?.listen({ chunk: (b) => heard.push([...b]), end: () => {} });
    seat.chunk(Uint8Array.from([5]));
    expect(heard).toEqual([[...head], [...cluster([1, 2])], [3, 4], [5]]);
    stop?.();
    seat.chunk(Uint8Array.from([6]));
    expect(heard).toHaveLength(4);
    media.dispose();
  });

  it('starts a listener at the next cluster when the one in progress was not held', () => {
    const bus = createEventBus({ clock });
    const media = createLiveMedia({ bus, clock });
    const seat = media.openVoice(SCOPE, CHANNEL.id);
    const head = ebml([0xbb]);
    // The recording starts before the conversation: its header is read, its sound is not held.
    expect(seat.chunk(Uint8Array.from([...head, ...cluster([1])]))).toBe(false);
    bus.publish(started('s-next'));
    seat.chunk(Uint8Array.from([2]));
    const heard: number[][] = [];
    media.voice('s-next')?.listen({ chunk: (b) => heard.push([...b]), end: () => {} });
    expect(heard).toEqual([]);
    // A cluster id cut across two chunks still counts.
    seat.chunk(Uint8Array.from([9, ...CLUSTER.slice(0, 2)]));
    seat.chunk(Uint8Array.from([...CLUSTER.slice(2), 7]));
    expect(heard).toEqual([[...head], [...CLUSTER, 7]]);
    media.dispose();
  });

  it('ends its listeners with the conversation and holds nothing after it', () => {
    const bus = createEventBus({ clock });
    const media = createLiveMedia({ bus, clock });
    const seat = media.openVoice(SCOPE, CHANNEL.id);
    bus.publish(started('s-end'));
    seat.chunk(Uint8Array.from([...ebml([]), ...cluster([1])]));
    let endedCount = 0;
    media.voice('s-end')?.listen({ chunk: () => {}, end: () => endedCount++ });
    bus.publish(ended('s-end'));
    expect(endedCount).toBe(1);
    expect(media.voice('s-end')).toBeUndefined();
    expect(seat.chunk(Uint8Array.from([2]))).toBe(false);
    media.dispose();
  });

  it('S20.12: a call whose runtime keeps its audio to itself says voice:false and has no voice', async () => {
    const bus = createEventBus({ clock });
    const media = createLiveMedia({ bus, clock });
    const seen: { type: string; data: unknown }[] = [];
    bus.subscribeAll((event) => void seen.push(event));
    // A phone call: no seat on its channel hands its audio to Cardea.
    media.openVoice(SCOPE, CHANNEL.id);
    bus.publish({ ...started('s-phone'), channel: { id: 'channel.phone-twilio', kind: 'live' } });
    await Promise.resolve();
    expect(seen.filter((e) => e.type === 'media.available').map((e) => e.data)).toEqual([
      { camera: false, room: false, voice: false },
    ]);
    expect(media.voice('s-phone')).toBeUndefined();
    media.dispose();
  });

  it('refuses a chunk that is not small base64 at the page bridge', () => {
    expect(voiceCopyBytes('GkXfow==')).toEqual(Uint8Array.from(EBML));
    expect(voiceCopyBytes('')).toBeUndefined();
    expect(voiceCopyBytes(42)).toBeUndefined();
    expect(voiceCopyBytes('<script>')).toBeUndefined();
    expect(voiceCopyBytes('A'.repeat(200_000))).toBeUndefined();
  });

  it('answers 404 for a conversation with no voice and asks for the token', async () => {
    const bus = createEventBus({ clock });
    const media = createLiveMedia({ bus, clock });
    const { server, url } = await operatorListener(media);
    try {
      expect((await fetch(url('s-none'))).status).toBe(401);
      expect((await fetch(url('s-none'), { headers: { authorization: `Bearer ${TOKEN}` } })).status).toBe(404);
    } finally {
      await server.close();
      media.dispose();
    }
  });
});

const browserPath = findChromium();
describe.skipIf(!browserPath)('the voice of a fake Meet page', () => {
  // One browser per test: a page closed while it records may take its browser down with it.
  let browser: Browser | undefined;
  let scratch: string;
  let savedTmp: string | undefined;
  beforeEach(async () => {
    browser = await chromium.launch({
      executablePath: browserPath,
      headless: true,
      args: ['--disable-gpu', '--autoplay-policy=no-user-gesture-required'],
    });
  }, 60_000);
  afterEach(async () => {
    await browser?.close().catch(() => {});
    if (savedTmp === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = savedTmp;
    if (scratch) rmSync(scratch, { recursive: true, force: true });
  });

  /** A Meet page with the page script and the voice bridge, feeding `media`'s seat. */
  async function meetWithVoice(media: LiveMedia): Promise<Page> {
    const seat = media.openVoice(SCOPE, CHANNEL.id);
    if (browser === undefined) throw new Error('no browser');
    const page = await browser.newPage();
    await page.exposeBinding('cardeaVoiceCopy', ({ frame }, chunk: unknown) => {
      if (frame !== page.mainFrame() || new URL(frame.url()).origin !== 'https://meet.google.com') return;
      const bytes = voiceCopyBytes(chunk);
      if (bytes) seat.chunk(bytes);
    });
    await page.addInitScript(installVoice, undefined);
    await page.route('https://meet.google.com/**', (route) =>
      route.fulfill({ contentType: 'text/html', body: 'Meet' }),
    );
    await page.goto('https://meet.google.com/abc-defg-hij');
    await page.evaluate(() => {
      (globalThis as unknown as { cardeaVoice: { startVoiceCopy(): void } }).cardeaVoice.startVoiceCopy();
    });
    page.on('close', () => seat.close());
    return page;
  }

  /** One second of a loud tone at 24 kHz, as the page's `pcm` takes it. */
  const line = () => {
    const samples = new Int16Array(24_000);
    for (let i = 0; i < samples.length; i++)
      samples[i] = Math.round(12_000 * Math.sin((2 * Math.PI * 220 * i) / 24_000));
    return Buffer.from(samples.buffer).toString('base64');
  };

  it('S20.10: Opus chunks of a spoken line reach the operator route within a second of it starting', async () => {
    savedTmp = process.env.TMPDIR;
    scratch = mkdtempSync(join(tmpdir(), 'cardea-voice-'));
    process.env.TMPDIR = scratch;
    const bus = createEventBus({ clock });
    const media = createLiveMedia({ bus, clock });
    const available: unknown[] = [];
    bus.subscribeAll((event) => {
      if (event.type === 'media.available') available.push(event.data);
    });
    const { server, url } = await operatorListener(media);
    const page = await within('opening the Meet page', 20_000, meetWithVoice(media));
    try {
      bus.publish(started('s-meet'));
      await until(() => available.length > 0, 2_000);
      expect(available.at(-1)).toEqual({ camera: false, room: false, voice: true });

      const response = await within(
        'the voice route answering',
        10_000,
        fetch(url('s-meet'), { headers: { authorization: `Bearer ${TOKEN}` } }),
      );
      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toBe(VOICE_CONTENT_TYPE);
      expect(response.headers.get('cache-control')).toBe('no-store');
      const body = reader(response.body as ReadableStream<Uint8Array>);
      // The recording's header comes first, so the operator's player can decode from here on.
      await until(() => body.pieces.length > 0, 10_000);
      expect([...(body.pieces[0]?.bytes.slice(0, 4) ?? [])]).toEqual(EBML);
      // Quiet first: the chunks the page makes while the character says nothing.
      await until(() => body.pieces.length >= 3, 10_000);
      const quiet = Math.max(...body.pieces.slice(1).map((p) => p.bytes.byteLength), 1);

      const seen = body.pieces.length;
      // Start at the page's PCM input, excluding fixture creation and Playwright transfer.
      // Chromium and the Node reader have different performance time origins on the same host.
      const from = await within(
        'the page taking the spoken line',
        10_000,
        page.evaluate(async (data) => {
          const { cardeaVoice } = globalThis as unknown as { cardeaVoice: { pcm(d: string): Promise<void> } };
          const start = performance.timeOrigin + performance.now();
          await cardeaVoice.pcm(data);
          return start;
        }, line()),
      );
      // The spoken line is much larger than quiet Opus: the first such chunk arrives within a second.
      await until(() => body.pieces.slice(seen).some((p) => p.bytes.byteLength > quiet * 3), 3_000);
      const first = body.pieces.slice(seen).find((p) => p.bytes.byteLength > quiet * 3);
      const latency = (first?.at ?? Number.POSITIVE_INFINITY) - from;
      expect(latency).toBeGreaterThanOrEqual(0);
      expect(latency).toBeLessThan(1_000);
      body.cancel();
    } finally {
      await within('closing the Meet page', 10_000, page.close()).catch(() => {});
      await within('closing the operator listener', 10_000, server.close());
      media.dispose();
    }
    expect(readdirSync(scratch)).toEqual([]);
  }, 60_000);

  it('S20.11: the route closes when the conversation ends, and no audio file was written', async () => {
    savedTmp = process.env.TMPDIR;
    scratch = mkdtempSync(join(tmpdir(), 'cardea-voice-'));
    process.env.TMPDIR = scratch;
    const bus = createEventBus({ clock });
    const media = createLiveMedia({ bus, clock });
    const { server, url } = await operatorListener(media);
    const page = await meetWithVoice(media);
    try {
      bus.publish(started('s-ends'));
      const response = await fetch(url('s-ends'), { headers: { authorization: `Bearer ${TOKEN}` } });
      expect(response.status).toBe(200);
      const body = reader(response.body as ReadableStream<Uint8Array>);
      await until(() => body.pieces.length > 0, 10_000);
      bus.publish(ended('s-ends'));
      // The stream ends by itself, without the reader giving up.
      await expect(
        Promise.race([body.done.then(() => 'closed'), new Promise((r) => setTimeout(r, 3_000, 'open'))]),
      ).resolves.toBe('closed');
      expect((await fetch(url('s-ends'), { headers: { authorization: `Bearer ${TOKEN}` } })).status).toBe(404);
    } finally {
      await page.close().catch(() => {});
      await server.close();
      media.dispose();
    }
    // Nothing was written where a temporary file would go, and the relay and its route touch no file.
    expect(readdirSync(scratch)).toEqual([]);
    for (const source of ['../../src/live-media/index.ts', '../../src/http/live-media.ts']) {
      const text = readFileSync(new URL(source, import.meta.url), 'utf8');
      expect(text, source).not.toMatch(/from 'node:fs|from 'fs|createWriteStream|writeFile/);
    }
  }, 60_000);
});
