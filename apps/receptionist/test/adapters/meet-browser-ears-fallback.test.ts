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
