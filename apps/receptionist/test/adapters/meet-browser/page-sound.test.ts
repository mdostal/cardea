// PANT-4250 (s42-sound): the sound of the room, mixed in the page in a real browser with no window: what comes in over a
// connection and what Cardea says itself. No Meet, no network: two connections of the page to each other.
import { type Browser, chromium } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { installVoice } from '../../../src/adapters/channel/meet-browser/meet-page.js';
import { installPageSound, pageSoundReader } from '../../../src/adapters/channel/meet-browser/page-sound.js';
import { findChromium } from './chromium.js';

describe('what the page hands over', () => {
  const packet = (at: number, samples = 4096) => ({ at, audio: Buffer.alloc(samples * 2).toString('base64') });
  it('is put on this clock by the quickest packet, and anything else is left out', () => {
    let now = 10_000;
    const heard: number[] = [];
    const read = pageSoundReader(
      () => now,
      (_samples, atMs) => heard.push(atMs),
    );
    read(packet(100));
    now = 13_000; // Three seconds late, for a sound of a fifth of a second later.
    read(packet(300));
    read(packet(400, 100));
    read('<script>');
    read({ at: -1, audio: '' });
    expect(heard).toEqual([10_000, 10_200]);
  });
});

const browserPath = findChromium();
describe.skipIf(!browserPath)('the sound of the room in the page', () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await chromium.launch({
      executablePath: browserPath,
      headless: true,
      args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio'],
    });
  }, 60_000);
  afterAll(() => browser?.close());

  it('has everybody: each output of the decoder Meet brings, not the first alone', async () => {
    const page = await browser.newPage();
    const packets: Int16Array[] = [];
    await page.exposeFunction(
      'cardeaSoundFrame',
      pageSoundReader(Date.now, (samples) => packets.push(samples)),
    );
    await page.addInitScript(installPageSound);
    await page.route('https://meet.google.com/**', (route) =>
      route.fulfill({ contentType: 'text/html', body: 'Meet' }),
    );
    await page.goto('https://meet.google.com/abc-defg-hij');
    await page.evaluate(() =>
      (globalThis as unknown as { cardeaSound: { start(): Promise<void> } }).cardeaSound.start(),
    );
    // As Meet's own: three outputs, and the person who speaks now is on the one `speaks` names.
    await page.evaluate(`(async () => {
      const context = new AudioContext();
      const code = \`registerProcessor('neteq-processor', class extends AudioWorkletProcessor {
        constructor() { super(); this.speaks = -1; this.port.onmessage = (event) => { this.speaks = event.data; }; }
        process(inputs, outputs) {
          for (const channel of outputs[this.speaks] ?? []) channel.forEach((_, i) => { channel[i] = i % 40 < 20 ? 0.4 : -0.4; });
          return true;
        }
      })\`;
      await context.audioWorklet.addModule(URL.createObjectURL(new Blob([code], { type: 'text/javascript' })));
      window.decoder = new AudioWorkletNode(context, 'neteq-processor', { numberOfInputs: 0, numberOfOutputs: 3 });
      decoder.connect(context.destination, 0);
      await context.resume();
    })()`);
    const loudest = () => Math.max(0, ...packets.slice(-2).flatMap((samples) => [...samples]));
    for (const output of [0, 1, 2]) {
      await page.evaluate(`decoder.port.postMessage(${output})`);
      await expect.poll(loudest, { timeout: 15_000, message: `output ${output}` }).toBeGreaterThan(3_000);
      await page.evaluate(`decoder.port.postMessage(-1)`);
      await expect.poll(loudest, { timeout: 15_000 }).toBeLessThan(500);
    }
    await page.close();
  }, 60_000);

  it('loses nothing while the page itself stands still', async () => {
    const page = await browser.newPage();
    const packets: { samples: Int16Array; atMs: number }[] = [];
    await page.exposeFunction(
      'cardeaSoundFrame',
      pageSoundReader(Date.now, (samples, atMs) => packets.push({ samples, atMs })),
    );
    await page.addInitScript(installPageSound);
    await page.route('https://meet.google.com/**', (route) =>
      route.fulfill({ contentType: 'text/html', body: 'Meet' }),
    );
    await page.goto('https://meet.google.com/abc-defg-hij');
    await page.evaluate(() =>
      (globalThis as unknown as { cardeaSound: { start(): Promise<void> } }).cardeaSound.start(),
    );
    await page.evaluate(`(async () => {
      const context = new AudioContext();
      const code = \`registerProcessor('neteq-processor', class extends AudioWorkletProcessor {
        process(inputs, outputs) {
          for (const channel of outputs[0]) channel.fill(0.1 + currentTime / 100);
          return true;
        }
      })\`;
      await context.audioWorklet.addModule(URL.createObjectURL(new Blob([code], { type: 'text/javascript' })));
      window.decoder = new AudioWorkletNode(context, 'neteq-processor', { numberOfInputs: 0 });
      await context.resume();
    })()`);
    // The level says when a sample was made: ten seconds are a tenth.
    // The middle one of the packet's levels: on a loaded machine the browser itself drops ten milliseconds here and
    // there, which must not be read as a wrong time.
    const madeAt = (one?: { samples: Int16Array }) =>
      (([...(one?.samples ?? [])].sort((a, b) => a - b)[2_048] ?? 0) / 32_767 - 0.1) * 100;
    await expect.poll(() => madeAt(packets.at(-1)), { timeout: 15_000 }).toBeGreaterThan(1);
    const before = packets.length - 1;
    // As on a busy computer: nothing in the page runs for five seconds, and they go on speaking.
    await page.evaluate(`{ const until = Date.now() + 5000; while (Date.now() < until); }`);
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    const during = packets.slice(before);
    const steps = during.slice(1).map((one, i) => ({
      made: madeAt(one) - madeAt(during[i]),
      put: (one.atMs - (during[i]?.atMs ?? 0)) / 1_000,
    }));
    expect(madeAt(during.at(-1)) - madeAt(during[0])).toBeGreaterThan(5);
    // Every sixth of a second is there, once, and where it belongs.
    expect(Math.max(...steps.map(({ made }) => made))).toBeLessThan(0.3);
    expect(Math.min(...steps.map(({ made }) => made))).toBeGreaterThan(0.05);
    expect(Math.max(...steps.map(({ put }) => put))).toBeLessThan(0.4);
    await page.close();
  }, 60_000);

  it('has what the others say, runs through silence, and stops when told', async () => {
    const page = await browser.newPage();
    const packets: { samples: Int16Array; atMs: number }[] = [];
    await page.exposeFunction(
      'cardeaSoundFrame',
      pageSoundReader(Date.now, (samples, atMs) => packets.push({ samples, atMs })),
    );
    await page.addInitScript(installVoice, undefined);
    await page.addInitScript(installPageSound);
    await page.route('https://meet.google.com/**', (route) =>
      route.fulfill({ contentType: 'text/html', body: 'Meet' }),
    );
    await page.goto('https://meet.google.com/abc-defg-hij');
    const loudest = () => Math.max(0, ...packets.slice(-3).flatMap(({ samples }) => [...samples]));
    await page.evaluate(() =>
      (globalThis as unknown as { cardeaSound: { start(): Promise<void> } }).cardeaSound.start(),
    );
    // Nobody speaks: it runs all the same, silent.
    await expect.poll(() => packets.length, { timeout: 20_000 }).toBeGreaterThan(3);
    expect(loudest()).toBe(0);

    await page.evaluate(`(async () => {
      const context = new AudioContext();
      const tone = context.createOscillator();
      const out = context.createMediaStreamDestination();
      tone.connect(out);
      tone.start();
      const [a, b] = [new RTCPeerConnection(), new RTCPeerConnection()];
      a.onicecandidate = ({ candidate }) => candidate && b.addIceCandidate(candidate);
      b.onicecandidate = ({ candidate }) => candidate && a.addIceCandidate(candidate);
      a.addTrack(out.stream.getAudioTracks()[0], out.stream);
      await a.setLocalDescription(await a.createOffer());
      await b.setRemoteDescription(a.localDescription);
      await b.setLocalDescription(await b.createAnswer());
      await a.setRemoteDescription(b.localDescription);
    })()`);
    await expect.poll(loudest, { timeout: 20_000 }).toBeGreaterThan(3_000);
    // One packet after another, each a sixth of a second on.
    const [first, last] = [packets[0], packets.at(-1)];
    const each = ((last?.atMs as number) - (first?.atMs as number)) / (packets.length - 1);
    expect(each).toBeGreaterThan(120);
    expect(each).toBeLessThan(260);

    await page.evaluate(() => (globalThis as unknown as { cardeaSound: { stop(): void } }).cardeaSound.stop());
    const count = packets.length;
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(packets.length).toBeLessThanOrEqual(count + 1);
    await page.close();
  }, 60_000);
});
