// S20.20–S20.22, S20.24, S20.25 (s20-room-picture): the room picture draws only the tiles it may show.
//
// The joiner's own page scripts (`installVoice` for the character's camera, `installRoomPicture` for the
// picture) run in a real headless Chromium against a fake meeting page on this machine: every request is
// answered here, no Google page loads. Each fake participant's video is a solid colour, so a picture that
// shows any pixel of a tile it may not show is caught by counting those colours in the decoded JPEG.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Browser, type BrowserContext, chromium, type Page } from 'playwright-core';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { installVoice, type MeetCameraBoot } from '../../src/adapters/channel/meet-browser/meet-page.js';
import {
  installRoomPicture,
  type RoomCell,
  roomPictureBytes,
} from '../../src/adapters/channel/meet-browser/room-picture.js';
import { characterStateCues } from '../../src/character/cues.js';
import { createEventBus } from '../../src/events/bus.js';
import type { ConversationEvent } from '../../src/events/types.js';
import { LIVE_ROOM_ROUTE, liveMediaMount } from '../../src/http/live-media.js';
import { createOperatorServer } from '../../src/http/operator.js';
import { createLiveMedia, jpegSize, ROOM_PICTURE_HEIGHT, ROOM_PICTURE_WIDTH } from '../../src/live-media/index.js';
import { findChromium } from '../adapters/meet-browser/chromium.js';
import { bearer, captureLogger, RECEPTIONISTS, TOKEN, track } from '../http/support.js';
import { discPng } from '../support/png.js';

const CHROMIUM = findChromium();
const MEET_LINK = 'https://meet.google.com/abc-defg-hij';
const SLUG = 'studio';
const MEET = { kind: 'live' as const, id: 'channel.meet-browser' };
const REF = { scopeId: SLUG, sessionId: 'meet-one', channel: MEET };
const ROOM_URL = LIVE_ROOM_ROUTE.replace(':session', REF.sessionId);

type Rgb = [number, number, number];
const RED: Rgb = [230, 20, 20];
const GREEN: Rgb = [20, 200, 20];
const YELLOW: Rgb = [230, 220, 20];

/**
 * A meeting page shaped like Meet's grid: one tile per participant with its id, a name label and one
 * video. The receptionist's own tile carries no marker: the picture knows it by its camera track.
 */
const FAKE_MEETING = `<!doctype html><html><body style="margin:0;background:#000">
<div id="grid"></div>
<script>
  const grid = document.getElementById('grid');
  const painters = [];
  const tile = (id, name, video) => {
    const box = document.createElement('div');
    box.setAttribute('data-participant-id', id);
    const label = document.createElement('div');
    label.setAttribute('data-participant-name', '');
    label.textContent = name;
    box.append(video, label);
    grid.append(box);
    return box;
  };
  const colourVideo = (rgb) => {
    const canvas = document.createElement('canvas');
    canvas.width = 320;
    canvas.height = 180;
    const ctx = canvas.getContext('2d');
    const paint = () => {
      ctx.fillStyle = 'rgb(' + rgb.join(',') + ')';
      ctx.fillRect(0, 0, 320, 180);
    };
    paint();
    painters.push(setInterval(paint, 100));
    const video = document.createElement('video');
    video.muted = true;
    video.autoplay = true;
    video.playsInline = true;
    video.srcObject = canvas.captureStream(10);
    video.play();
    return video;
  };
  window.fake = {
    displayCalls: 0,
    async join() {
      const video = document.createElement('video');
      video.muted = true;
      video.autoplay = true;
      video.srcObject = await navigator.mediaDevices.getUserMedia({ audio: true, video: true });
      await video.play();
      tile('self-device', 'Marlow', video);
    },
    add(id, name, rgb) {
      tile(id, name, colourVideo(rgb));
    },
    rename(id, name) {
      document.querySelector('[data-participant-id="' + id + '"] [data-participant-name]').textContent = name;
    },
    ready: () =>
      [...document.querySelectorAll('video')].every((video) => video.readyState >= 2 && video.videoWidth > 0),
    /** Counts the picture's pixels of each colour, from the JPEG the bridge received. */
    async count(b64) {
      const img = new Image();
      img.src = 'data:image/jpeg;base64,' + b64;
      await img.decode();
      const canvas = document.createElement('canvas');
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0);
      const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      const counts = { red: 0, green: 0, yellow: 0, card: 0 };
      for (let i = 0; i < data.length; i += 4) {
        const r = data[i], g = data[i + 1], b = data[i + 2];
        if (r > 170 && g < 90 && b < 90) counts.red += 1;
        else if (g > 150 && r < 90 && b < 90) counts.green += 1;
        else if (r > 170 && g > 160 && b < 90) counts.yellow += 1;
        else if (Math.abs(r - 0x5f) < 12 && Math.abs(g - 0x63) < 12 && Math.abs(b - 0x68) < 12) counts.card += 1;
      }
      return counts;
    },
  };
  // A tab or screen capture, if anything asked for one, would be counted here.
  if (navigator.mediaDevices) {
    navigator.mediaDevices.getDisplayMedia = async () => {
      window.fake.displayCalls += 1;
      throw new DOMException('no', 'NotAllowedError');
    };
  }
</script>
</body></html>`;

interface Counts {
  red: number;
  green: number;
  yellow: number;
  card: number;
}

declare const window: {
  fake: {
    displayCalls: number;
    join(): Promise<void>;
    add(id: string, name: string, rgb: Rgb): void;
    rename(id: string, name: string): void;
    ready(): boolean;
    count(b64: string): Promise<Counts>;
  };
  cardeaRoom?: { allow(ids: unknown): void; cells(): RoomCell[]; pictures(): { count: number; maxMs: number } };
};

const CAMERA: MeetCameraBoot = {
  background: '#202733',
  states: { idle: `data:image/png;base64,${discPng(256, [90, 110, 200]).toString('base64')}` },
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
            : undefined,
      },
      liveMedia: liveMediaMount({ media }),
    }),
  );
  bus.publish({
    ...REF,
    type: 'session.started',
    data: { contactId: 'guest', assurance: 'claimed', controls: [], mode: 'screen' },
  });
  const get = () => app.inject({ method: 'GET', url: ROOM_URL, headers: bearer(TOKEN) });
  return { seen, media, get };
}

describe.skipIf(CHROMIUM === undefined)('S20.20–S20.25 the room picture', () => {
  let browser: Browser;
  const contexts: BrowserContext[] = [];
  beforeAll(async () => {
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
  });

  /**
   * A meeting with the receptionist's own tile and `tiles`, whose room pictures come over the same checks
   * as the joiner's bridge. `latest()` is the newest picture's colour counts, `after()` waits for a newer one.
   */
  async function meeting(tiles: [id: string, name: string, rgb: Rgb][], onPicture?: (jpeg: Uint8Array) => void) {
    const context = await browser.newContext();
    contexts.push(context);
    await context.route('**/*', (route) =>
      route.request().url().startsWith(MEET_LINK)
        ? route.fulfill({ status: 200, contentType: 'text/html', body: FAKE_MEETING })
        : route.abort(),
    );
    const page: Page = await context.newPage();
    let last: Uint8Array | undefined;
    let received = 0;
    await page.exposeBinding('cardeaRoomPicture', ({ frame }, jpeg: unknown) => {
      if (frame !== page.mainFrame() || new URL(frame.url()).origin !== 'https://meet.google.com') return;
      const bytes = roomPictureBytes(jpeg);
      if (!bytes) return;
      last = bytes;
      received += 1;
      onPicture?.(bytes);
    });
    await page.addInitScript(installVoice, CAMERA);
    await page.addInitScript(installRoomPicture);
    await page.goto(MEET_LINK);
    await page.evaluate(() => window.fake.join());
    for (const [id, name, rgb] of tiles)
      await page.evaluate(([i, n, c]) => window.fake.add(i, n, c), [id, name, rgb] as const);
    await until(
      () => page.evaluate(() => window.fake.ready()),
      (ready) => ready,
      'tile videos',
    );
    const count = (jpeg: Uint8Array) =>
      page.evaluate((b64) => window.fake.count(b64), Buffer.from(jpeg).toString('base64'));
    /** The next picture composed after now, with the page's account of its cells. */
    const after = async () => {
      const from = received + 1;
      await until(
        () => received,
        (n) => n > from,
        'a newer room picture',
      );
      const jpeg = last as Uint8Array;
      return { jpeg, counts: await count(jpeg), cells: await page.evaluate(() => window.cardeaRoom?.cells() ?? []) };
    };
    const allow = (ids: string[]) => page.evaluate((next) => window.cardeaRoom?.allow(next), ids);
    return { page, after, allow };
  }

  it('S20.20 an empty allowed list gives the character and two grey cards with names, no pixel of the videos', async () => {
    const room = await meeting([
      ['p-ana', 'Ana', RED],
      ['p-ben', 'Ben', GREEN],
    ]);
    const shut = await room.after();
    expect(shut.cells).toEqual([
      { name: 'Ana', drawn: false, share: false },
      { name: 'Ben', drawn: false, share: false },
    ]);
    expect(shut.counts.red).toBe(0);
    expect(shut.counts.green).toBe(0);
    expect(shut.counts.card).toBeGreaterThan(1000);
    const size = jpegSize(shut.jpeg);
    expect(size?.width).toBe(ROOM_PICTURE_WIDTH);
    expect(size?.height).toBe(ROOM_PICTURE_HEIGHT);

    // The control: the same page draws a tile once its id is allowed, and only that one.
    await room.allow(['p-ana']);
    const open = await room.after();
    expect(open.cells.map((cell) => cell.drawn)).toEqual([true, false]);
    expect(open.counts.red).toBeGreaterThan(5000);
    expect(open.counts.green).toBe(0);
  }, 60_000);

  it('S20.21 the picture code reads video elements and labels only, and never asks for a tab or window capture', async () => {
    const source = installRoomPicture.toString();
    expect(source).not.toMatch(
      /getDisplayMedia|getUserMedia|captureStream|captureVisibleTab|tabCapture|chooseDesktopMedia|screenshot|html2canvas/i,
    );
    // Its only pictures: a tile's video and the receptionist's own camera canvas.
    const sources = [...source.matchAll(/drawImage\(\s*\.\.\.\s*fit\(\s*(\w+)/g)].map((m) => m[1]);
    expect(new Set(sources)).toEqual(new Set(['character', 'video']));
    expect([...source.matchAll(/drawImage\(/g)]).toHaveLength(sources.length);
    // Nothing in the Meet joiner takes a screenshot or a display capture either.
    const dir = join(import.meta.dirname, '../../src/adapters/channel/meet-browser');
    for (const file of readdirSync(dir).filter((name) => name.endsWith('.ts'))) {
      expect(readFileSync(join(dir, file), 'utf8'), file).not.toMatch(
        /getDisplayMedia|captureVisibleTab|tabCapture|\.screenshot\(/,
      );
    }

    const room = await meeting([['p-ana', 'Ana', RED]]);
    await room.allow(['p-ana']);
    await room.after();
    await room.after();
    expect(await room.page.evaluate(() => window.fake.displayCalls)).toBe(0);
  }, 60_000);

  it('S20.22 two tiles with one name, one allowed by id, are both grey cards', async () => {
    const room = await meeting([
      ['p-sam-1', 'Sam', RED],
      ['p-sam-2', 'sam ', GREEN],
    ]);
    await room.allow(['p-sam-1']);
    const both = await room.after();
    expect(both.cells.map((cell) => cell.drawn)).toEqual([false, false]);
    expect(both.counts.red).toBe(0);
    expect(both.counts.green).toBe(0);

    // Once the names differ, the allowed one is drawn.
    await room.page.evaluate(() => window.fake.rename('p-sam-2', 'Kim'));
    const apart = await room.after();
    expect(apart.cells.map((cell) => cell.drawn)).toEqual([true, false]);
    expect(apart.counts.red).toBeGreaterThan(5000);
    expect(apart.counts.green).toBe(0);
  }, 60_000);

  it('S20.24 a renamed allowed participant is still drawn by id; a newcomer with the old name is a grey card', async () => {
    const room = await meeting([
      ['p-ana', 'Ana', RED],
      ['p-ben', 'Ben', GREEN],
    ]);
    // Ana and Cleo are allowed by the operator; Cleo has not joined.
    await room.allow(['p-ana', 'p-ben', 'p-cleo']);
    const before = await room.after();
    expect(before.cells.map((cell) => cell.drawn)).toEqual([true, true]);

    await room.page.evaluate(() => window.fake.rename('p-ana', 'Cleo'));
    await room.page.evaluate(([i, n, c]) => window.fake.add(i, n, c), ['p-new', 'Ana', YELLOW] as const);
    await until(
      () => room.page.evaluate(() => window.fake.ready()),
      (ready) => ready,
      'the newcomer video',
    );
    const now = await room.after();
    expect(now.cells).toEqual([
      { name: 'Cleo', drawn: true, share: false },
      { name: 'Ben', drawn: true, share: false },
      { name: 'Ana', drawn: false, share: false },
    ]);
    expect(now.counts.red).toBeGreaterThan(3000);
    expect(now.counts.green).toBeGreaterThan(3000);
    expect(now.counts.yellow).toBe(0);
  }, 60_000);

  it('S20.25 with room_picture off the seat takes no picture: media.available says room false, the route 404', async () => {
    const off = rig();
    const seat = off.media.openSeat(SLUG, MEET.id);
    expect(seat.takesRoom).toBe(false);
    let refused = 0;
    const room = await meeting([['p-ana', 'Ana', RED]], (jpeg) => {
      if (!seat.room(jpeg)) refused += 1;
    });
    await room.allow(['p-ana']);
    await room.after();
    expect(refused).toBeGreaterThan(0);
    expect((await off.get()).statusCode).toBe(404);
    const available = off.seen.filter((event) => event.type === 'media.available');
    expect(available.map((event) => event.data)).toEqual([{ camera: true, room: false, voice: false }]);
    seat.close();
    off.media.dispose();

    // With `ask` the same pictures reach the route, at most 640x360, and the event carries no picture.
    const ask = rig();
    const asked = ask.media.openSeat(SLUG, MEET.id, { room: true });
    const shown = await meeting([['p-ana', 'Ana', RED]], (jpeg) => void asked.room(jpeg));
    await shown.after();
    const reply = await until(ask.get, (r) => r.statusCode === 200, 'the room picture on the route');
    expect(reply.headers['content-type']).toBe('image/jpeg');
    expect(reply.headers['cache-control']).toBe('no-store');
    expect(jpegSize(reply.rawPayload)).toEqual({ width: ROOM_PICTURE_WIDTH, height: ROOM_PICTURE_HEIGHT });
    expect(ask.seen.filter((event) => event.type === 'media.available').map((event) => event.data)).toEqual([
      { camera: true, room: true, voice: false },
    ]);
    expect(JSON.stringify(ask.seen)).not.toMatch(/jpeg|base64/i);
    asked.close();
    ask.media.dispose();
  }, 60_000);
});
