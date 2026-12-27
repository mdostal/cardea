// PANT-3654: `numbers.fallback` takes an https address of the operator's own, or off, and needs a person's approval;
// it hands the address to the phone path, which gives the phone company both addresses. Fictional numbers only.
import { describe, expect, it, vi } from 'vitest';
import { changeFallback, fallbackLine } from '../../src/operations/ops/phone-lines.js';
import { openSystemStore } from '../../src/store/system-store.js';
import { makeHome } from '../store/fixtures.js';

describe('numbers.fallback (PANT-3654)', () => {
  it('takes an https address or off, never another address', () => {
    const parse = (address: string) => fallbackLine.input.safeParse({ number: '+14155550103', address }).success;
    expect(parse('https://backup.example.test/answer')).toBe(true);
    expect(parse('off')).toBe(true);
    expect(parse('http://backup.example.test/answer')).toBe(false);
    expect(parse('javascript:alert(1)')).toBe(false);
    expect(fallbackLine.class).toBe('approval_required');
    expect(fallbackLine.surfaces).toEqual({ cli: true, api: true, mcp: true });
  });

  it('refuses a number that is not here, and changes nothing', async () => {
    const home = makeHome();
    await (await openSystemStore(home)).close();
    const fallback = vi.fn(async () => undefined);
    const ctx = { home, services: { phoneNumbers: { fallback } } } as unknown as Parameters<typeof changeFallback>[0];
    await expect(changeFallback(ctx, '+14155550103', () => true, null)).rejects.toThrow(/not here/);
    expect(fallback).not.toHaveBeenCalled();
  });
});
