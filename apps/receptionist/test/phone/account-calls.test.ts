// PANT-4256: how many calls the phone account holds, counting every leg of every receptionist. A meeting takes one
// only where a caller still has one left, or where the operator said it may.
import { describe, expect, it } from 'vitest';
import { createAccountCalls } from '../../src/phone/account-calls.js';

function rig(limit: number) {
  const at = { now: 1_000_000, limit };
  const calls = createAccountCalls({ limit: async () => at.limit, now: () => at.now });
  return { at, calls };
}

describe('the calls of the phone account (PANT-4256)', () => {
  it.each([
    // limit, up, last call allowed, free
    [1, 0, false, false],
    [1, 0, true, true],
    [1, 1, true, false],
    [2, 0, false, true],
    [2, 1, false, false],
    [2, 1, true, true],
    [2, 2, true, false],
    [5, 3, false, true],
    [5, 4, false, false],
  ])('of %i with %i up, the last one allowed: %s, there is one: %s', async (limit, up, lastCall, free) => {
    const { calls } = rig(limit);
    calls.count(() => up);
    expect(await calls.lineFree(lastCall)).toBe(free);
  });

  it('counts every line of the install, and what the account itself has up', async () => {
    const { calls } = rig(4);
    const first = calls.count(() => 1);
    calls.count(() => 1);
    expect(calls.up()).toBe(2);
    expect(await calls.lineFree(false, async () => 3)).toBe(false);
    expect(await calls.lineFree(false, async () => 0)).toBe(true);
    first();
    expect(calls.up()).toBe(1);
  });

  it('an account that does not answer leaves no call for a meeting, unless it may take the last one', async () => {
    const { calls } = rig(5);
    const down = () => Promise.reject(new Error('down'));
    expect(await calls.lineFree(false, down)).toBe(false);
    expect(await calls.lineFree(true, down)).toBe(true);
    // Looked at again, it answers.
    expect(await calls.lineFree(false, async () => 0)).toBe(true);
  });

  it('two meetings that start together do not both take the last one', async () => {
    const { at, calls } = rig(2);
    expect(await Promise.all([calls.lineFree(false), calls.lineFree(false)])).toEqual([true, false]);
    // A call that was never placed is forgotten soon.
    at.now += 10_001;
    expect(await calls.lineFree(false)).toBe(true);
  });

  it('a changed setting counts at once', async () => {
    const { at, calls } = rig(1);
    expect(await calls.lineFree(false)).toBe(false);
    at.limit = 5;
    expect(await calls.lineFree(false)).toBe(true);
  });
});
