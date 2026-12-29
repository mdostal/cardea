// PANT-4169: what the operator is told when the said name, the listing and the numbers do not fit together. Invented names.
import { describe, expect, it } from 'vitest';
import { differences, listingFits } from '../../src/records/WhoCalled';

describe('who called, side by side (PANT-4169)', () => {
  it.each([
    ['Riley Sample', 'SAMPLE RILEY'],
    ['Riley Sample from Example Studio', 'EXAMPLE STUDIO I'],
    ['Riley Montgomerysample', 'MONTGOMERYSAMP'],
    ['Zoë', 'ZOE EXAMPLE'],
    ['Al', 'SAMPLE AL'],
  ])('%s fits the listing %s', (said, listed) => expect(listingFits(said, listed)).toBe(true));

  it.each([
    ['Riley Sample', 'EXAMPLE STUDIO'],
    ['Al', 'SAMPLE ALEX'],
    ['Riley Sample', 'WIRELESS CALLER'],
  ])('%s does not fit the listing %s', (said, listed) => expect(listingFits(said, listed)).toBe(false));

  it('says nothing when all fits, or when there is nothing to compare', () => {
    const all = { said: 'Riley Sample', listed: 'SAMPLE RILEY', from: '+15555550142', back: '555-555-0142' };
    expect(differences({ ...all, check: 'verified' })).toEqual([]);
    expect(differences({ said: 'Riley', check: 'unchecked' })).toEqual([]);
  });

  it('names each difference once', () => {
    const odd = differences({
      said: 'Riley Sample',
      listed: 'EXAMPLE STUDIO',
      from: '+15555550142',
      back: '555-555-0199',
      check: 'not_verified',
    });
    expect(odd).toHaveLength(3);
  });
});
