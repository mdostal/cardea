// S20.01–S20.03 (s20-camera-mirror): the operator's live view sees the character as the meeting does.
//
// The joiner's own camera code runs in a real headless Chromium against a fake meeting page on this
// machine (every request is answered here, no Google page loads). Its 320x180 copies come over the
// same page bridge the joiner exposes, decoded by the joiner's own `cameraCopyBytes`, into the live-media
// module, and are read back through the operator listener's camera route.
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type Browser, type BrowserContext, chromium, type Page } from 'playwright-core';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  cameraCopyBytes,
  installVoice,
  type MeetCameraBoot,
} from '../../src/adapters/channel/meet-browser/meet-page.js';
import { characterStateCues } from '../../src/character/cues.js';
import { createEventBus } from '../../src/events/bus.js';
import type { ConversationEvent } from '../../src/events/types.js';
import type { TokenRecord } from '../../src/home/token.js';
import { LIVE_CAMERA_ROUTE, liveMediaMount } from '../../src/http/live-media.js';
import { createOperatorServer } from '../../src/http/operator.js';
import { createPublicServer } from '../../src/http/public.js';
import { CAMERA_COPY_HEIGHT, CAMERA_COPY_WIDTH, createLiveMedia, jpegSize } from '../../src/live-media/index.js';
import { findChromium } from '../adapters/meet-browser/chromium.js';
import { bearer, captureLogger, RECEPTIONISTS, TOKEN, track } from '../http/support.js';
import { discPng } from '../support/png.js';

const CHROMIUM = findChromium();
const MEET_LINK = 'https://meet.google.com/abc-defg-hij';
const SLUG = 'studio';
const MEET = { kind: 'live' as const, id: 'channel.meet-browser' };
const REF = { scopeId: SLUG, sessionId: 'meet-one', channel: MEET };
const URL_OF = (sessionId: string) => LIVE_CAMERA_ROUTE.replace(':session', sessionId);

const TOKENS: Record<string, TokenRecord> = {
  'token-read-only-0000000001': { id: 'tok_read', scopes: ['read'], receptionists: 'all' },
  'token-sensitive-annex-0001': { id: 'tok_annex', scopes: ['read', 'read_sensitive'], receptionists: ['annex'] },
  'token-sensitive-studio-001': { id: 'tok_studio', scopes: ['read', 'read_sensitive'], receptionists: ['studio'] },
};

const FAKE_MEETING = `<!doctype html><html><body>
<video id="tile" autoplay muted playsinline width="320" height="180"></video>
<script>
  const tile = document.getElementById('tile');
  window.fake = {
    async join() {
      tile.srcObject = await navigator.mediaDevices.getUserMedia({ audio: true, video: true });
      await tile.play();
    },
    ready: () => tile.readyState >= 2 && tile.videoWidth > 0,
  };
</script>
</body></html>`;

declare const window: {
  fake: { join(): Promise<void>; ready(): boolean };
  cardeaCamera?: { setState(state: string): void; copies(): { count: number; maxMs: number; totalMs: number } };
};

/** Two pictures that differ in every pixel the disc covers: blue when idle, orange when thinking. */
const CAMERA: MeetCameraBoot = {
  background: '#202733',
  states: {
    idle: `data:image/png;base64,${discPng(256, [90, 110, 200]).toString('base64')}`,
    thinking: `data:image/png;base64,${discPng(256, [230, 140, 40]).toString('base64')}`,
  },
  cues: characterStateCues(),
  displayName: 'Marlow · Front desk',
};

async function until<T>(read: () => Promise<T> | T, ok: (value: T) => boolean, what: string, ms = 20_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const value = await Promise.resolve()
      .then(read)
      .catch(() => undefined);
    if (value !== undefined && ok(value)) return value;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

function rig() {
  const bus = createEventBus({ clock: { now: Date.now } });
  const seen: ConversationEvent[] = [];
  bus.subscribeAll((event) => void seen.push(event));
  const media = createLiveMedia({ bus, clock: { now: Date.now } });
  const app = track(
    createOperatorServer({
      version: '9.9.9-test',
      host: '127.0.0.1',
      port: 0,
      logger: captureLogger().log,
      api: {
        readToken: async () => TOKEN,
        listReceptionists: async () => RECEPTIONISTS,
        resolveBearer: async (presented) =>
          presented === TOKEN
            ? { id: 'tok_operator', scopes: ['read', 'read_sensitive', 'write', 'admin'], receptionists: 'all' }
            : TOKENS[presented],
      },
      liveMedia: liveMediaMount({ media }),
    }),
  );
  const start = () =>
    bus.publish({
      ...REF,
      type: 'session.started',
      data: { contactId: 'guest', assurance: 'claimed', controls: [], mode: 'screen' },
    });
  const end = () =>
    bus.publish({
      ...REF,
      type: 'session.ended',
      data: { durationMs: 1500, turns: 1, endedBy: 'engine', outcome: 'ended' },
    });
  const get = (headers: Record<string, string> = bearer(TOKEN), sessionId = REF.sessionId) =>
    app.inject({ method: 'GET', url: URL_OF(sessionId), headers });
  return { bus, seen, media, app, start, end, get };
}

describe.skipIf(CHROMIUM === undefined)('S20.01–S20.03 the live camera copy', () => {
  let browser: Browser;
  const contexts: BrowserContext[] = [];
  let home: string;
  const homeBefore = process.env.CARDEA_HOME;
  beforeAll(async () => {
    // The install home of this run: nothing may appear under it.
    home = mkdtempSync(join(tmpdir(), 'cardea-camera-mirror-'));
    process.env.CARDEA_HOME = home;
    browser = await chromium.launch({
      executablePath: CHROMIUM,
      headless: true,
      args: ['--disable-gpu', '--autoplay-policy=no-user-gesture-required'],
    });
  }, 60_000);
  afterEach(async () => {
    for (const context of contexts.splice(0)) await context.close().catch(() => {});
  });
  afterAll(async () => {
    await browser?.close();
    if (homeBefore === undefined) delete process.env.CARDEA_HOME;
    else process.env.CARDEA_HOME = homeBefore;
    rmSync(home, { recursive: true, force: true });
  });

  /** A meeting whose page hands its copies to `onCopy`, through the same checks as the joiner's bridge. */
  async function meeting(onCopy: (jpeg: Uint8Array) => void): Promise<Page> {
    const context = await browser.newContext();
    contexts.push(context);
    await context.route('**/*', (route) =>
      route.request().url().startsWith(MEET_LINK)
        ? route.fulfill({ status: 200, contentType: 'text/html', body: FAKE_MEETING })
        : route.abort(),
    );
    const page = await context.newPage();
    await page.exposeBinding('cardeaCameraCopy', ({ frame }, jpeg: unknown) => {
      if (frame !== page.mainFrame() || new URL(frame.url()).origin !== 'https://meet.google.com') return;
      const bytes = cameraCopyBytes(jpeg);
      if (bytes) onCopy(bytes);
    });
    await page.addInitScript(installVoice, CAMERA);
    await page.goto(MEET_LINK);
    await page.evaluate(() => window.fake.join());
    await until(
      () => page.evaluate(() => window.fake.ready()),
      (ready) => ready,
      'camera frames',
    );
    return page;
  }

  it('S20.01 the route answers a JPEG of at most 320x180 that changes as the canvas changes', async () => {
    const { seen, media, start, get } = rig();
    start();
    const seat = media.openSeat(SLUG, MEET.id);
    let taken = 0;
    const page = await meeting((jpeg) => {
      if (seat.frame(jpeg)) taken += 1;
    });

    const first = await until(get, (reply) => reply.statusCode === 200, 'the first copy');
    expect(first.headers['content-type']).toBe('image/jpeg');
    expect(first.headers['cache-control']).toBe('no-store');
    const size = jpegSize(first.rawPayload);
    expect(size).toBeDefined();
    expect(size?.width).toBeLessThanOrEqual(CAMERA_COPY_WIDTH);
    expect(size?.height).toBeLessThanOrEqual(CAMERA_COPY_HEIGHT);

    await page.evaluate(() => window.cardeaCamera?.setState('thinking'));
    const next = await until(
      get,
      (reply) => reply.statusCode === 200 && !reply.rawPayload.equals(first.rawPayload),
      'a copy of the changed canvas',
    );
    expect(jpegSize(next.rawPayload)).toEqual(size);

    // At most 2 fps, and the copies do not hold up the 15 fps camera (a frame is 66 ms).
    const startedAt = Date.now();
    const before = taken;
    await new Promise((resolve) => setTimeout(resolve, 2_000));
    expect(taken - before).toBeLessThanOrEqual(Math.ceil(((Date.now() - startedAt) / 1000) * 2) + 1);
    const copies = await page.evaluate(() => window.cardeaCamera?.copies());
    expect(copies?.count).toBeGreaterThan(2);
    expect(copies?.maxMs).toBeLessThan(30);

    // The event says whether there is a camera, and carries no picture.
    const available = seen.filter((event) => event.type === 'media.available');
    expect(available.map((event) => event.data)).toEqual([{ camera: true, room: false, voice: false }]);
    expect(JSON.stringify(seen)).not.toMatch(/jpeg|base64/i);
  }, 60_000);

  it('S20.02 the public listener answers 404, and the operator route 401 without a token', async () => {
    const { media, start, get } = rig();
    start();
    const seat = media.openSeat(SLUG, MEET.id);
    await meeting((jpeg) => void seat.frame(jpeg));
    await until(get, (reply) => reply.statusCode === 200, 'the first copy');

    expect((await get({})).statusCode).toBe(401);
    expect((await get({ authorization: 'Bearer not-a-token-at-all-000001' })).statusCode).toBe(401);
    expect((await get(bearer('token-read-only-0000000001'))).statusCode).toBe(403);
    expect((await get(bearer('token-sensitive-annex-0001'))).statusCode).toBe(404);
    expect((await get(bearer('token-sensitive-studio-001'))).statusCode).toBe(200);

    const pub = track(createPublicServer());
    const reply = await pub.inject({ method: 'GET', url: URL_OF(REF.sessionId), headers: bearer(TOKEN) });
    expect(reply.statusCode).toBe(404);
    expect(reply.headers['content-type'] ?? '').not.toMatch(/image/);
  }, 60_000);

  it('S20.03 when the conversation ends the frame is gone, and nothing was written under the home', async () => {
    const { media, start, end, get } = rig();
    start();
    const seat = media.openSeat(SLUG, MEET.id);
    const page = await meeting((jpeg) => void seat.frame(jpeg));
    await until(get, (reply) => reply.statusCode === 200, 'the first copy');

    end();
    expect(media.camera(REF.sessionId)).toBeUndefined();
    expect((await get()).statusCode).toBe(404);
    // The page keeps sending until the seat closes; none of it is kept for a conversation that ended.
    const copiesNow = (await page.evaluate(() => window.cardeaCamera?.copies()))?.count ?? 0;
    await until(
      () => page.evaluate(() => window.cardeaCamera?.copies()),
      (copies) => (copies?.count ?? 0) > copiesNow,
      'a copy after the end',
    );
    expect(media.camera(REF.sessionId)).toBeUndefined();
    seat.close();
    media.dispose();

    expect(readdirSync(home, { recursive: true })).toEqual([]);
  }, 60_000);
});
