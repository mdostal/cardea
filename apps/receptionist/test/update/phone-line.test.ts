// What an update says about the phone line (PANT-3755): before the stop, that the line goes down; after
// the start, whether a new address answers and every number took it, waiting a bounded time. Never an
// address or a number in what it says.
import { describe, expect, it } from 'vitest';
import type { HomePath } from '../../src/home/resolve.js';
import { checkReachable } from '../../src/tunnel/check.js';
import { type PhoneLineDeps, phoneLineWatch } from '../../src/update/phone-line.js';

const home = '/nowhere' as HomePath;
const OLD = 'https://old-quick.example.test';
const NEW = 'https://new-quick.example.test';

type Held = { bound: number; problem: string | null };

function rig(over: {
  provider?: string;
  addresses: string[];
  numbers: Held[][];
  answers?: (address: string) => Promise<boolean>;
  waitMs?: number;
}) {
  let clock = 0;
  let setting = 0;
  let number = 0;
  const deps: Partial<PhoneLineDeps> = {
    settings: async () => {
      const address = over.addresses[Math.min(setting, over.addresses.length - 1)] as string;
      setting += 1;
      return { 'tunnel.provider': over.provider ?? 'cloudflared', public_base_url: address };
    },
    numbers: async () => {
      const held = over.numbers[Math.min(number, over.numbers.length - 1)] as Held[];
      number += 1;
      return held;
    },
    answers: over.answers ?? (async (address) => address === NEW),
    waitMs: over.waitMs ?? 60_000,
    pollMs: 5_000,
    now: () => clock,
    sleep: async (ms) => {
      clock += ms;
    },
  };
  return { watch: phoneLineWatch(home, deps), elapsed: () => clock };
}

describe('the phone line around an update restart (PANT-3755)', () => {
  it('says a quick tunnel line goes down until its new address answers, and says when it is back', async () => {
    const bound = [{ bound: 1, problem: null }];
    const { watch } = rig({
      addresses: [OLD, OLD, OLD, NEW],
      numbers: [bound, bound, bound, [{ bound: 0, problem: null }], bound],
    });
    expect(await watch.before()).toContain('free temporary address, new on every start');
    const after = await watch.after();
    expect(after).toBe('The phone line is back: the number rings at an address that answers.');
    expect(after).not.toContain('example.test');
  });

  it('says nothing when no number takes calls here', async () => {
    const { watch } = rig({ addresses: [OLD], numbers: [[]] });
    expect(await watch.before()).toBeUndefined();
    expect(await watch.after()).toBeUndefined();
  });

  it('says the line is not back, and why, when a new address never resolves, checked for real', async () => {
    const never = 'https://never-in-dns.invalid';
    const { watch, elapsed } = rig({
      addresses: [OLD, never],
      numbers: [[{ bound: 1, problem: null }]],
      answers: async (address) => (await checkReachable(address, fetch, 2_000)).outcome === 'reachable',
      waitMs: 10_000,
    });
    await watch.before();
    const after = await watch.after();
    expect(after).toMatch(/^The phone line is not back yet: the address calls come in at does not answer yet\./);
    expect(after).toContain('cardea numbers list');
    expect(after).not.toContain('invalid');
    expect(elapsed()).toBeLessThanOrEqual(10_000);
  }, 30_000);

  it("never counts the old quick address, and names a number's problem", async () => {
    const { watch } = rig({
      addresses: [OLD],
      numbers: [[{ bound: 0, problem: 'the carrier refused the new address.' }]],
      answers: async () => true,
      waitMs: 120_000,
    });
    await watch.before();
    expect(await watch.after()).toBe(
      'The phone line is not back after 2 minutes: the carrier refused the new address. Cardea keeps repairing it by itself; cardea numbers list shows each number.',
    );
  });

  it('says a fixed address goes down only while Cardea restarts', async () => {
    const { watch } = rig({
      provider: 'none',
      addresses: [OLD],
      numbers: [[{ bound: 1, problem: null }]],
      answers: async () => true,
    });
    expect(await watch.before()).toContain('usually within a minute');
    expect(await watch.after()).toContain('The phone line is back');
  });
});
