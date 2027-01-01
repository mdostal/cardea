// PANT-3641: the listed name is outside text. It is kept on one line, capped, and dropped when the carrier
// only sent a placeholder or the number itself.
import { describe, expect, it } from 'vitest';
import { LISTED_NAME_MAX, listedNameOf } from '../../src/contracts/listed-name.js';

describe('listedNameOf (PANT-3641)', () => {
  it('keeps a name on one capped line and drops placeholders', () => {
    expect(listedNameOf('EXAMPLE STUDIO')).toBe('EXAMPLE STUDIO');
    expect(listedNameOf('  EXAMPLE\r\n\tSTUDIO\u202E ')).toBe('EXAMPLE STUDIO');
    expect(listedNameOf('A'.repeat(100))).toBe('A'.repeat(LISTED_NAME_MAX));
    for (const none of [
      undefined,
      null,
      '',
      '   ',
      '+1 (555) 555-0101',
      '15555550101',
      'Unknown',
      'UNAVAILABLE',
      'n/a',
    ]) {
      expect(listedNameOf(none), String(none)).toBeUndefined();
    }
  });
});
