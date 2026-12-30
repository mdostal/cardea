// PANT-2888: what fits in memory, as the join and doctor read it.
import { describe, expect, it } from 'vitest';
import { SEAT_BUDGET, seatRefusal, seatRoom } from '../../src/core/seat-memory.js';

const MB = 1024 * 1024;
// The service, its reserve, and two meetings in a browser.
const SIZED_FOR_TWO = (SEAT_BUDGET.idleMb + SEAT_BUDGET.reserveMb + 2 * SEAT_BUDGET.seatMb) * MB;

describe('seat memory (PANT-2888)', () => {
  it('a machine sized for two takes two seats and holds the third', () => {
    const reading = { totalBytes: SIZED_FOR_TWO, availableBytes: SIZED_FOR_TWO - SEAT_BUDGET.idleMb * MB };
    expect(seatRoom(reading)).toEqual({ sizedFor: 2, fitNow: 2 });
    expect(seatRefusal(reading, 0)).toBeUndefined();
    expect(seatRefusal(reading, 1)).toBeUndefined();
    expect(seatRefusal(reading, 2)).toBe(
      'The meeting cannot be joined: this machine has memory for 2 meetings in a browser, and 2 are running (a seat needs 800 MB; install setting meeting_seat_mb).',
    );
  });

  it('holds a seat when what is free now is short, however large the machine', () => {
    const reading = { totalBytes: 64 * 1024 * MB, availableBytes: 1200 * MB };
    expect(seatRoom(reading).fitNow).toBe(0);
    expect(seatRefusal(reading, 0)).toBe(
      'The meeting cannot be joined: 1200 MB of memory is free, and a meeting in a browser needs 800 MB with 512 MB left over (install setting meeting_seat_mb).',
    );
  });

  it('a machine with 4 GB holds more than the two meetings the old budget allowed', () => {
    const reading = { totalBytes: 4096 * MB, availableBytes: 3500 * MB };
    expect(seatRoom(reading)).toEqual({ sizedFor: 4, fitNow: 3 });
  });

  it('reads a larger seat from the budget it is given', () => {
    const reading = { totalBytes: SIZED_FOR_TWO, availableBytes: SIZED_FOR_TWO };
    expect(seatRoom(reading, { ...SEAT_BUDGET, seatMb: 2 * SEAT_BUDGET.seatMb })).toEqual({ sizedFor: 1, fitNow: 1 });
    expect(seatRoom({ totalBytes: 512 * MB, availableBytes: 0 })).toEqual({ sizedFor: 0, fitNow: 0 });
  });
});
