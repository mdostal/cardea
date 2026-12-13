// A signed-in browser may call the operations the screens call, and no others (PANT-2312). The server
// holds the list; this test reads the screens' source and fails when a screen calls an operation the
// browser would be refused, or when the list names one that no screen calls.
import { describe, expect, it } from 'vitest';
import { BROWSER_OPERATIONS } from '../../../receptionist/src/control/ui/browser-operations.ts';

const SOURCES = import.meta.glob<string>('../../src/**/*.{ts,tsx}', { query: '?raw', import: 'default', eager: true });

describe('what a signed-in browser may call', () => {
  it('is what the screens call, and nothing else', () => {
    const called = new Set<string>();
    for (const source of Object.values(SOURCES)) {
      for (const match of source.matchAll(/\.call\(\s*'([a-z_.]+)'/g)) called.add(match[1] ?? '');
    }
    expect([...called].sort()).toEqual(Object.keys(BROWSER_OPERATIONS).sort());
  });
});
