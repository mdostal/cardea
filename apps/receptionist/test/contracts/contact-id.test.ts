import { describe, expect, it } from 'vitest';
import { deriveContactId } from '../../src/contracts/index.js';

// Fictional numbers from the reserved 555-01xx range.
const number = '+15555550123';
const other = '+15555550188';

describe('deriveContactId', () => {
  it('stable per receptionist, opaque, never the number', () => {
    const first = deriveContactId('salt-a', 'phone', number);
    expect(deriveContactId('salt-a', 'phone', number)).toBe(first);
    expect(deriveContactId('salt-b', 'phone', number)).not.toBe(first);
    expect(deriveContactId('salt-a', 'phone', other)).not.toBe(first);
    expect(deriveContactId('salt-a', 'console', number)).not.toBe(first);

    for (const id of [first, deriveContactId('salt-b', 'phone', number), deriveContactId('salt-a', 'phone', other)]) {
      expect(id).toMatch(/^ct_[0-9a-f]{24}$/);
      expect(id).toHaveLength(27);
      // No run of four or more of the number's digits appears in the id.
      const digits = number.replace(/\D/g, '');
      for (let start = 0; start + 4 <= digits.length; start++) {
        expect(id).not.toContain(digits.slice(start, start + 4));
      }
    }
  });
});
