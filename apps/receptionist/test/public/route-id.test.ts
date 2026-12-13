import { describe, expect, it } from 'vitest';
import { newRouteId, parseRouteId, ROUTE_ID_LENGTH } from '../../src/public/route-id.js';
import { parseSlug } from '../../src/store/slug.js';

describe('S1.69 route ids', () => {
  it('route ids are opaque and slugs never parse', () => {
    const ids = new Set<string>();
    for (let n = 0; n < 10_000; n += 1) {
      const id = newRouteId();
      expect(id).toMatch(/^[a-z2-7]{26}$/);
      expect(parseRouteId(id)).toBe(id);
      ids.add(id);
    }
    expect(ids.size).toBe(10_000);
    expect(ROUTE_ID_LENGTH).toBe(26);

    // Every position varies: an id is random bits, not a counter or a name.
    const sample = [...ids];
    for (let position = 0; position < ROUTE_ID_LENGTH; position += 1) {
      expect(new Set(sample.map((id) => id[position])).size, `position ${position}`).toBeGreaterThan(4);
    }

    const id = sample[0] ?? '';
    const refused: unknown[] = [
      // Slugs, as a receptionist would be named.
      'studio',
      'example-studio',
      'front-desk-2',
      'a'.repeat(32),
      id.toUpperCase(),
      id.slice(0, 25),
      `${id}a`,
      `${id.slice(0, 25)}b`, // a last character no 128-bit id ends with
      `${id.slice(0, 12)}-${id.slice(13)}`,
      `${id.slice(0, 12)}1${id.slice(13)}`, // 0, 1, 8 and 9 are not in the alphabet
      ` ${id.slice(1)}`,
      `${id}\n`,
      '00000000-0000-4000-8000-000000000000',
      '',
      undefined,
      null,
      42,
      [id],
      { toString: () => id },
    ];
    for (const value of refused) expect(parseRouteId(value), String(value)).toBeUndefined();
    for (const slug of ['studio', 'example-studio', 'front-desk-2']) {
      expect(parseSlug(slug).ok).toBe(true);
      expect(parseRouteId(slug)).toBeUndefined();
    }
  });
});
