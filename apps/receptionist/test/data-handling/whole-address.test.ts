// Erasing a person by email deletes the meeting lines that hold their address whole, never a longer
// address that contains it (PANT-3069). Example domains only.
import { describe, expect, it } from 'vitest';
import { holdsWholeAddress } from '../../src/data-handling/whole-address.js';

describe('a whole address in a meeting line (PANT-3069)', () => {
  it('finds the address alone, in a sentence and at its end, in any case', () => {
    expect(holdsWholeAddress('avery@example.com', 'avery@example.com')).toBe(true);
    expect(holdsWholeAddress('My email is Avery@Example.COM, thanks', 'avery@example.com')).toBe(true);
    expect(holdsWholeAddress('Write to <avery@example.com>.', 'avery@example.com')).toBe(true);
  });

  it('skips a longer address that holds it', () => {
    expect(holdsWholeAddress('dana.avery@example.com', 'avery@example.com')).toBe(false);
    expect(holdsWholeAddress('joann@corp.example', 'ann@corp.example')).toBe(false);
    expect(holdsWholeAddress('x@example.com.test', 'x@example.com')).toBe(false);
    expect(holdsWholeAddress('x@example.com-mail.test', 'x@example.com')).toBe(false);
  });

  it('finds the address after a longer one in the same line', () => {
    expect(holdsWholeAddress('dana.avery@example.com and avery@example.com', 'avery@example.com')).toBe(true);
  });
});
