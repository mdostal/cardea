// A page on a slow line (PANT-4909): the shared page holds the company back and collects nothing, so the company drops
// by its own rules as it does today: a talk loses sound, a stream that is far behind is ended.
import type { Socket } from 'node:net';
import { setImmediate as soon } from 'node:timers/promises';
import { beforeEach, expect, it } from 'vitest';
import {
  ask,
  company,
  door,
  doorStore,
  join2,
  send,
  signIn,
  socket,
  type TestCompany,
  type TestDoor,
} from './support.js';

const MOST_WAITING = 256 * 1024;
let one: TestCompany;
let gate: TestDoor;
let base: string;
let token: string;
let pages: Set<Socket>;

beforeEach(async () => {
  one = await company('one', 'Marigold');
  const store = doorStore();
  base = `/ui/c/${(await join2(store, one)).tag}`;
  gate = await door(store);
  pages = new Set();
  gate.app.server.on('connection', (page) => pages.add(page));
  ({ token } = await signIn(gate));
});

/** Makes `bytes` in steps, and returns the most the shared page held for its pages at any time. */
async function produce(bytes: number, step: number, make: () => void): Promise<number> {
  let most = 0;
  for (let made = 0; made < bytes; made += step) {
    make();
    await soon();
    for (const page of pages) most = Math.max(most, page.writableLength);
  }
  return most;
}

const MB = 1024 * 1024;

it('a talk on a slow line loses sound at the company, and nothing piles up here', async () => {
  const talk = await socket(gate.url, `${base}/api/v1/ui/voice`);
  talk.ws.send(JSON.stringify({ t: 'start', token, receptionist: 'studio' }));
  await expect.poll(() => talk.notices.length).toBe(1);
  talk.ws.pause();
  const frame = Buffer.alloc(32_000, 1);
  const most = await produce(40 * MB, frame.length, () => one.play(frame));
  expect(most).toBeLessThan(MOST_WAITING);
  talk.ws.resume();
  const got = () => talk.sound.reduce((sum, { length }) => sum + length, 0);
  // Sound that comes after the slow stretch is heard again.
  await expect
    .poll(() => {
      one.play(Buffer.alloc(320, 9));
      return talk.sound.at(-1)?.[0];
    })
    .toBe(9);
  expect(got()).toBeGreaterThan(0);
  expect(got()).toBeLessThan(35 * MB);
});

it('a live voice that is not read is ended by the company, and nothing piles up here', async () => {
  const listening = await send(gate.url, `${base}/api/live/talk%3A0001/voice`, { token });
  const chunk = Buffer.alloc(32_000, 1);
  expect(await produce(40 * MB, chunk.length, () => one.relay(chunk))).toBeLessThan(MOST_WAITING);
  let got = 0;
  for await (const part of listening) got += (part as Buffer).length;
  expect(got).toBeGreaterThan(0);
  expect(got).toBeLessThan(35 * MB);
});

it('an event stream that is not read is ended by the company, and the others go on', async () => {
  const slow = await send(gate.url, `${base}/api/v1/events/stream?slug=studio`, { token });
  const line = 'word '.repeat(400).trim();
  const count = 10_000;
  expect(await produce(count, 1, () => one.say(line))).toBeLessThan(MOST_WAITING);
  let text = 0;
  for await (const part of slow) text += (part as Buffer).length;
  expect(text).toBeGreaterThan(0);
  expect(text).toBeLessThan(count * line.length);
  expect((await ask(gate.url, `${base}/api/v1/status`, { token })).status).toBe(200);
});
