// s48-all-heard: two people at once, on any of the three sound outputs of Meet's decoder, all the way to the
// recognizer: the page's listening code in a real browser with no window, and the ears that hand its sound on. The
// recording has a test of its own (page-sound.test.ts) and proves nothing here. No Meet, no network.
import { type Browser, chromium } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { meetingEars } from '../../../src/adapters/channel/meet-browser/ears.js';
import { installReceivers, toggleCapture } from '../../../src/adapters/channel/meet-browser/remote-audio.js';
import type { StreamingStt } from '../../../src/contracts/meeting.js';
import { findChromium } from './chromium.js';

const LOW = { hertz: 300, says: 'The blue tiles arrive on Tuesday.' };
const HIGH = { hertz: 900, says: 'Somebody has to open the gate.' };

/** Writes what a voice says by its pitch, once it pauses. A mix of two voices has neither pitch. */
const byPitch: StreamingStt = (final) => {
  let heard: number[] = [];
  let quiet = 0;
  return {
    push(samples, frame) {
      if (frame?.voiced) {
        quiet = 0;
        heard.push(...samples);
        return;
      }
      if (heard.length === 0 || ++quiet < 8) return;
      let rises = 0;
      for (let i = 1; i < heard.length; i++) if ((heard[i - 1] ?? 0) < 0 && (heard[i] ?? 0) >= 0) rises++;
      const hertz = (rises * 24_000) / heard.length;
      heard = [];
      final([LOW, HIGH].find((voice) => Math.abs(voice.hertz - hertz) < 60)?.says ?? `(${Math.round(hertz)} Hz)`);
    },
    close() {},
  };
};

const browserPath = findChromium();
describe.skipIf(!browserPath)('everybody is heard', () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await chromium.launch({
      executablePath: browserPath,
      headless: true,
      args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio'],
    });
  }, 60_000);
  afterAll(() => browser?.close());

  it('two people in turn and at once, on each of the three outputs', async () => {
    const page = await browser.newPage();
    const record: string[] = [];
    const report = vi.fn();
    const ears = meetingEars(
      { now: Date.now, setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: () => {} },
      (line) => record.push(line.text),
      vi.fn(),
      report,
      vi.fn(),
    );
    ears.start(byPitch);
    await page.exposeFunction('cardeaFrame', (packet: unknown) => ears.frame(packet));
    await page.addInitScript(installReceivers);
    await page.route('https://meet.google.com/**', (route) =>
      route.fulfill({ contentType: 'text/html', body: 'Meet' }),
    );
    await page.goto('https://meet.google.com/abc-defg-hij');
    // As Meet's own decoder: three outputs, one for each voice heard at once; `pitches` is who is on which.
    await page.evaluate(`(async () => {
      const context = new AudioContext();
      const code = \`registerProcessor('neteq-processor', class extends AudioWorkletProcessor {
        constructor() { super(); this.pitches = []; this.port.onmessage = (event) => { this.pitches = event.data; }; }
        process(inputs, outputs) {
          outputs.forEach((channels, output) => {
            const pitch = this.pitches[output];
            if (pitch) for (const channel of channels) channel.forEach((_, i) => {
              channel[i] = 0.4 * Math.sin(2 * Math.PI * pitch * (currentFrame + i) / sampleRate);
            });
          });
          return true;
        }
      })\`;
      await context.audioWorklet.addModule(URL.createObjectURL(new Blob([code], { type: 'text/javascript' })));
      window.decoder = new AudioWorkletNode(context, 'neteq-processor', { numberOfInputs: 0, numberOfOutputs: 3 });
      decoder.connect(context.destination, 0);
      await context.resume();
    })()`);
    expect(await page.evaluate<boolean, boolean | 'pause'>(toggleCapture, true)).toBe(true);

    /** They speak for most of a second, then pause; what was written of it. */
    const speak = async (pitches: number[], lines: number): Promise<string[]> => {
      const before = record.length;
      await page.evaluate(`decoder.port.postMessage(${JSON.stringify(pitches)})`);
      await new Promise((resolve) => setTimeout(resolve, 800));
      await page.evaluate(`decoder.port.postMessage([])`);
      await expect
        .poll(() => record.length - before, { timeout: 10_000, message: `written of ${pitches}` })
        .toBe(lines);
      return record.slice(before).sort();
    };
    const on = (output: number, voice: { hertz: number }, other?: { hertz: number }): number[] => {
      const pitches = [0, 0, 0];
      pitches[output] = voice.hertz;
      if (other) pitches[(output + 1) % 3] = other.hertz;
      return pitches;
    };
    for (const output of [0, 1, 2]) {
      expect(await speak(on(output, LOW), 1), `output ${output}`).toEqual([LOW.says]);
      expect(await speak(on(output, HIGH), 1), `output ${output}`).toEqual([HIGH.says]);
      expect(await speak(on(output, LOW, HIGH), 2), `outputs ${output} and the next`).toEqual([HIGH.says, LOW.says]);
    }
    expect(report).not.toHaveBeenCalled();
    ears.close();
    await page.close();
  }, 90_000);
});
