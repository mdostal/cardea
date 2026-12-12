// S1.83: one numbers suite runs against two adapters; a broken adapter fails only its own run.
import * as vitest from 'vitest';
import { describe, expect, it } from 'vitest';
import type { NumbersAdapter } from '../../../src/contracts/numbers.js';
import { numbersConformance } from '../../conformance/numbers.suite.js';
import { createFakeNumbers } from '../../support/fake-numbers.js';
import { twilioOverFake } from './helpers.js';

const ADAPTERS = [
  { id: 'numbers.twilio (fake HTTP)', create: async () => twilioOverFake().numbers },
  { id: 'numbers.memory', create: async () => createFakeNumbers() },
];

for (const adapter of ADAPTERS) numbersConformance(adapter, vitest);

/** Records the suite's test names and outcomes per adapter, outside vitest. */
async function runOffline(adapters: { id: string; create(): Promise<unknown> }[]) {
  const results: { name: string; passed: boolean }[] = [];
  const tests: { name: string; fn: () => unknown }[] = [];
  let prefix = '';
  const harness = {
    describe: (name: string, fn: () => void) => {
      const outer = prefix;
      prefix = `${outer}${name} > `;
      fn();
      prefix = outer;
    },
    it: (name: string, fn: () => unknown) => tests.push({ name: `${prefix}${name}`, fn }),
    expect: vitest.expect,
  };
  for (const adapter of adapters) numbersConformance(adapter, harness);
  for (const test of tests) {
    try {
      await test.fn();
      results.push({ name: test.name, passed: true });
    } catch {
      results.push({ name: test.name, passed: false });
    }
  }
  return results;
}

describe('numbers conformance', () => {
  it('one suite runs against two numbers adapters', async () => {
    const broken = (): NumbersAdapter => {
      const real = createFakeNumbers();
      return { ...real, buy: async (offerId) => real.buy(offerId, { e164: `+${offerId.replace(/^offer-/, '')}` }) };
    };
    const results = await runOffline([
      { id: 'numbers.twilio', create: async () => twilioOverFake().numbers },
      { id: 'numbers.memory', create: async () => createFakeNumbers() },
      { id: 'numbers.broken', create: async () => broken() },
    ]);
    const of = (id: string) => results.filter((r) => r.name.startsWith(`numbers conformance: ${id} >`));
    expect(of('numbers.twilio').length).toBeGreaterThan(1);
    expect(of('numbers.twilio').length).toBe(of('numbers.memory').length);
    expect(of('numbers.twilio').every((r) => r.passed)).toBe(true);
    expect(of('numbers.memory').every((r) => r.passed)).toBe(true);
    expect(
      of('numbers.broken')
        .filter((r) => !r.passed)
        .map((r) => r.name),
    ).toEqual(['numbers conformance: numbers.broken > buy refuses without the typed number and buys with it']);
  });
});
