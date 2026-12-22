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
