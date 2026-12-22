import { expect, it, vi } from 'vitest';
import { meetingEars } from '../../src/adapters/channel/meet-browser/ears.js';
import { meetingClock } from '../meetings/rig.js';

it.each(['no_audio', 'capture_failed', 'stt_failed'])(
  'S10.07 keeps captions after %s and ignores late STT',
  (reason) => {
    const clock = meetingClock();
    const deliver = vi.fn();
    const report = vi.fn();
    const disable = vi.fn();
    const ears = meetingEars(clock, deliver, vi.fn(), report, disable);
    let late: ((text: string) => void) | undefined;
    let fail: (() => void) | undefined;
    ears.start((final, failed) => {
      late = final;
      fail = failed;
      return { push: vi.fn(), close: vi.fn() };
    });
    const line = { speaker: 'Guest', text: 'Help' };
    if (reason === 'no_audio') clock.elapse(2600);
    else {
      ears.frame({ id: 1, at: 100, audio: Buffer.from(new Int16Array(512).fill(1200).buffer).toString('base64') });
      ears.captions([line]);
      if (reason === 'capture_failed') ears.failed();
      else fail?.();
    }
    ears.captions(reason === 'no_audio' ? [line] : []);
    late?.('duplicate');
    ears.captions([{ ...line, text: 'Next' }]);
    expect(deliver.mock.calls.map(([item]) => item.text)).toEqual(['Help', 'Next']);
    expect(report.mock.calls).toEqual([[{ fallback: reason }]]);
    expect(disable).toHaveBeenCalledOnce();
  },
);

it.each([
  { deltas: ['Please call back.'], before: 0 },
  { deltas: ['Please call me back'], before: 0 },
  { deltas: ['Please', 'call back'], before: 0 },
  { deltas: ['Please', 'call back'], before: 1 },
  { deltas: ['Please', 'call back'], before: 2 },
])('S10.07 reconciles $deltas with $before captions before the final and late captions after', ({ deltas, before }) => {
  const clock = meetingClock();
  const deliver = vi.fn();
  const report = vi.fn();
  const disable = vi.fn();
  const ears = meetingEars(clock, deliver, vi.fn(), report, disable);
  let finish!: (text: string) => void;
  ears.start((final) => {
    finish = final;
    return { push: vi.fn(), close: vi.fn() };
  });
  const speaker = 'Guest';
  const frame = (value: number) =>
    ears.frame({
      id: 1,
      name: speaker,
      at: clock.now(),
      audio: Buffer.from(new Int16Array(512).fill(value).buffer).toString('base64'),
    });
  const caption = (text: string) => ears.captions([{ speaker, text }]);
  const silence = (ms: number) => {
    for (let elapsed = 0; elapsed < ms; elapsed += 200) {
      clock.elapse(200);
      frame(0);
      ears.captions([]);
    }
  };
  frame(1500);
  deltas.slice(0, before).forEach(caption);
  silence(800);
  finish('Please call back!');
  silence(2000);
  deltas.slice(before).forEach(caption);
  silence(4000);
  expect(deliver.mock.calls.map(([line]) => line.text)).toEqual(['Please call back!']);
  expect(report).not.toHaveBeenCalled();
  expect(disable).not.toHaveBeenCalled();

  // Silence is still audio. A genuinely missing final must release the new caption.
  caption('Another question');
  expect(disable).not.toHaveBeenCalled();
  silence(3600);
  expect(report.mock.calls).toEqual([[{ fallback: 'stt_failed' }]]);
  expect(deliver.mock.calls.map(([line]) => line.text)).toEqual(['Please call back!', 'Another question']);
  ears.close();
});

// PANT-3265: in a real call "Okay." was captioned on its own, the sentence went on for four more seconds,
// and the recognizer, which writes at a pause, was given up on in the middle of it.
it.each([
  { talks: 8000, kept: true },
  { talks: 16_000, kept: false },
])('waits for a recognizer while somebody keeps talking for $talks ms', ({ talks, kept }) => {
  const clock = meetingClock();
  const deliver = vi.fn();
  const report = vi.fn();
  const ears = meetingEars(clock, deliver, vi.fn(), report, vi.fn());
  let finish!: (text: string) => void;
  ears.start((final) => {
    finish = final;
    return { push: vi.fn(), close: vi.fn() };
  });
  const speak = () =>
    ears.frame({
      id: 1,
      name: 'Guest',
      at: clock.now(),
      audio: Buffer.from(new Int16Array(512).fill(1500).buffer).toString('base64'),
    });
  speak();
  ears.captions([{ speaker: 'Guest', text: 'Okay.' }]);
  for (let elapsed = 0; elapsed < talks; elapsed += 200) {
    clock.elapse(200);
    speak();
    ears.captions([]);
  }
  if (!kept) return expect(report.mock.calls).toEqual([[{ fallback: 'stt_failed' }]]);
  finish('Okay, we take cake orders by phone.');
  expect(report).not.toHaveBeenCalled();
  expect(deliver.mock.calls.map(([line]) => line.text)).toEqual(['Okay, we take cake orders by phone.']);
});
