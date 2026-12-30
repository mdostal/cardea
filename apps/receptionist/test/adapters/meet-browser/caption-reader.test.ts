// PANT-3265: a real 17-minute Meet call heard a corrected caption as a second question, and a number that was
// read out slowly as four turns. The captions below are the ones Meet showed, with placeholder names.
import { describe, expect, it, vi } from 'vitest';
import { meetingEars } from '../../../src/adapters/channel/meet-browser/ears.js';
import { captionReader } from '../../../src/adapters/channel/meet-browser/meet-page.js';
import { meetingClock } from '../../meetings/rig.js';

/** Plays captions as [ms, text] and gives what was passed on, read every 200 ms as the joiner does. */
function heard(shown: readonly (readonly [number, string])[]): string[] {
  const read = captionReader();
  const out: string[] = [];
  const last = shown.at(-1)?.[0] ?? 0;
  for (let now = 0; now <= last + 3000; now += 200) {
    const text = shown.filter(([at]) => at <= now).at(-1)?.[1];
    if (text) out.push(...read([{ id: 1, speaker: 'Guest', text }], now).map((line) => line.text));
  }
  return out;
}

describe('captions that Meet goes back over (PANT-3265)', () => {
  it('does not hear a changed capital or full stop as a second sentence', () => {
    expect(
      heard([
        [0, 'I run a small Bakery called Example Bread.'],
        [800, 'I run a small bakery called Example Bread.'],
      ]),
    ).toEqual(['I run a small Bakery called Example Bread.']);
    expect(
      heard([
        [0, 'Fair enough.'],
        [1000, 'Fair enough, you sound pretty good.'],
      ]),
    ).toEqual(['Fair enough.', 'you sound pretty good.']);
  });

  it('tells when a line was begun, not when its caption stood still', () => {
    const read = captionReader();
    const lines = [];
    const shown = (now: number) =>
      now < 5000 ? 'We'.padEnd(2 + now / 100, ' o') : now < 9000 ? 'We open.' : 'We open. And we close';
    for (let now = 2000; now <= 12_000; now += 200) {
      lines.push(...read([{ id: 1, speaker: 'Guest', text: shown(now) }], now));
    }
    expect(lines.map(({ text, saidAt }) => [text, saidAt])).toEqual([
      ['We open.', 1000],
      ['And we close', 8000],
    ]);
  });

  it('passes on a line that left the screen before it stood still', () => {
    const read = captionReader();
    const row = (id: number, text: string) => ({ id, speaker: 'Guest', text });
    expect(read([row(1, 'We leave on the ninth')], 1000)).toEqual([]);
    expect(read([row(2, 'of June.')], 9000)).toEqual([{ speaker: 'Guest', text: 'We leave on the ninth', saidAt: 0 }]);
    expect(read([row(2, 'of June.')], 9800).map(({ text }) => text)).toEqual(['of June.']);
    // One that was passed on already is not said again.
    expect(read([], 11_000)).toEqual([]);
  });

  it('waits for the rest of a number that is read out slowly', () => {
    expect(
      heard([
        [0, 'My number is 555.'],
        [1000, 'My number is 555-0.'],
        [1800, 'My number is 555-010.'],
        [3400, 'My number is 555-0100.'],
      ]),
    ).toEqual(['My number is 555-0100.']);
  });

  it('passes on a corrected word or number, so that nothing said is lost', () => {
    expect(
      heard([
        [0, 'Please call me on Tuesday.'],
        [800, 'Please call me on Thursday.'],
      ]),
    ).toEqual(['Please call me on Tuesday.', 'Please call me on Thursday.']);
    expect(
      heard([
        [0, 'My number is 555.'],
        [2600, 'My number is 555-0100.'],
      ]),
    ).toEqual(['My number is 555.', 'My number is 555-0100.']);
  });
});

it('keeps listening in an empty meeting until somebody comes (PANT-3265)', () => {
  const clock = meetingClock();
  const deliver = vi.fn();
  const report = vi.fn();
  const ears = meetingEars(clock, deliver, vi.fn(), report, vi.fn());
  let finish!: (text: string) => void;
  ears.start((final) => {
    finish = final;
    return { push: vi.fn(), close: vi.fn() };
  });
  // Ten minutes alone: Meet sends no sound at all.
  for (let i = 0; i < 3000; i++) {
    clock.elapse(200);
    ears.captions([]);
  }
  expect(report).not.toHaveBeenCalled();
  const audio = Buffer.from(new Int16Array(512).fill(1500).buffer).toString('base64');
  ears.frame({ id: 1, name: 'Guest', at: clock.now(), audio });
  finish('Good morning.');
  expect(deliver.mock.calls.map(([line]) => line.text)).toEqual(['Good morning.']);
  ears.close();
});

it('keeps listening when the caption of a sentence in another language is other words (PANT-3265)', () => {
  const clock = meetingClock();
  const deliver = vi.fn();
  const report = vi.fn();
  const ears = meetingEars(clock, deliver, vi.fn(), report, vi.fn());
  let finish!: (text: string) => void;
  ears.start((final) => {
    finish = final;
    return { push: vi.fn(), close: vi.fn() };
  });
  const frame = (value: number) =>
    ears.frame({
      id: 1,
      at: clock.now(),
      audio: Buffer.from(new Int16Array(512).fill(value).buffer).toString('base64'),
    });
  const quiet = (ms: number) => {
    for (let elapsed = 0; elapsed < ms; elapsed += 200) {
      clock.elapse(200);
      frame(0);
      ears.captions([]);
    }
  };
  frame(1500);
  finish('¿Puedes hablar un poco de español?');
  quiet(600);
  ears.captions([{ speaker: 'Guest', text: 'What does a blur on Poco day is Daniel.' }]);
  quiet(6000);
  expect(report).not.toHaveBeenCalled();
  frame(1500);
  finish('Okay, back to English.');
  expect(deliver.mock.calls.map(([line]) => line.text)).toEqual([
    '¿Puedes hablar un poco de español?',
    'Okay, back to English.',
  ]);
  // Nothing was recognized near this one: the recognizer is broken, and the caption is passed on.
  quiet(5000);
  ears.captions([{ speaker: 'Guest', text: 'Are you still there?' }]);
  quiet(3800);
  expect(report.mock.calls).toEqual([[{ fallback: 'stt_failed' }]]);
  expect(deliver.mock.calls.at(-1)?.[0].text).toBe('Are you still there?');
  ears.close();
});
