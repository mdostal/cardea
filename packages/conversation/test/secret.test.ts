import { inspect } from 'node:util';
import { describe, expect, it } from 'vitest';
import { Secret } from '../src/index.js';

describe('Secret', () => {
  it('reads redacted in toString, toJSON and inspect', () => {
    const secret = Secret.of('test-key-placeholder');
    expect(String(secret)).toBe('[redacted]');
    expect(`${secret}`).toBe('[redacted]');
    expect(secret.toString()).toBe('[redacted]');
    expect(JSON.stringify(secret)).toBe('"[redacted]"');
    expect(JSON.stringify({ key: secret })).toBe('{"key":"[redacted]"}');
    expect(inspect(secret)).toBe('[redacted]');
    expect(inspect({ nested: { key: secret } }, { depth: 5 })).not.toContain('test-key-placeholder');
    expect(Object.keys(secret)).toEqual([]);
  });

  it('reveals the value only on request', () => {
    expect(Secret.of('test-key-placeholder').reveal()).toBe('test-key-placeholder');
  });
});
