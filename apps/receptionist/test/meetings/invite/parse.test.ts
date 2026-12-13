// J3.13, J3.16 (j3-invite-parser): one deterministic answer, in a closed shape.
import { describe, expect, it } from 'vitest';
import { InviteResultSchema, parseInvite } from '../../../src/meetings/invite/parse.js';
import { loadFixtures, US } from './fixtures.js';

const LINES = [
  'Join the meeting: https://zoom.us/j/81234567890',
  'Or join with Teams: https://teams.microsoft.com/meet/2345678901234?p=ExAmPlE',
  '+19005550100,,81234567890# premium line',
  '+442079460000,,81234567890# GB',
  '+16465550100,,81234567890# US (New York)',
];

describe('J3.13 several ways in', () => {
  it('several ways in, one deterministic answer', () => {
    const options = { allowedCountries: US };
    const text = LINES.join('\n');
    const first = parseInvite({ description: text }, options);
    const second = parseInvite({ description: text }, options);
    expect(second).toEqual(first);
    expect(JSON.stringify(second)).toBe(JSON.stringify(first));
    // The first recognised link; the first number the policy allows (premium and GB are skipped).
    expect(first).toEqual({
      platform: 'zoom',
      link: 'https://zoom.us/j/81234567890',
      dialIn: { e164: '+16465550100', digits: ',,81234567890#' },
    });

    // The same lines in another order: the answer follows the order, and is again stable.
    const reordered = [...LINES].reverse().join('\n');
    const third = parseInvite({ description: reordered }, options);
    expect(parseInvite({ description: reordered }, options)).toEqual(third);
    expect(third).toEqual({
      platform: 'teams',
      link: 'https://teams.microsoft.com/meet/2345678901234?p=ExAmPlE',
      dialIn: { e164: '+16465550100', digits: ',,81234567890#' },
    });

    // Moving the GB number into the allowed list makes it the first allowed one.
    expect(parseInvite({ description: text }, { allowedCountries: ['GB', 'US'] }).dialIn?.e164).toBe('+442079460000');
    // Structured entries come before the location, the location before the description.
    expect(
      parseInvite(
        {
          conference: [{ kind: 'link', value: 'https://meet.google.com/abc-defg-hij' }],
          location: 'https://example.webex.com/meet/placeholder',
          description: text,
        },
        options,
      ).link,
    ).toBe('https://meet.google.com/abc-defg-hij');
    expect(
      parseInvite({ location: 'https://example.webex.com/meet/placeholder', description: text }, options).link,
    ).toBe('https://example.webex.com/meet/placeholder');
  });
});

describe('J3.16 closed output', () => {
  it('closed output', () => {
    const allowedKeys = new Set(['platform', 'link', 'dialIn', 'reason']);
    for (const item of loadFixtures()) {
      const result = parseInvite(item.input, { allowedCountries: US });
      expect(result, item.file).toEqual(item.expected);
      expect(InviteResultSchema.safeParse(result).success, item.file).toBe(true);
      for (const key of Object.keys(result)) expect(allowedKeys.has(key), `${item.file} ${key}`).toBe(true);
      if (result.dialIn) expect(Object.keys(result.dialIn).sort()).toEqual(['digits', 'e164']);
    }
    const good = { platform: 'zoom', link: 'https://zoom.us/j/81234567890' };
    expect(InviteResultSchema.safeParse(good).success).toBe(true);
    const bad: unknown[] = [
      { ...good, title: 'Planted words' },
      { ...good, note: '' },
      { platform: 'zoom', dialIn: { e164: '+16465550100', digits: '123#', label: 'x' } },
      { platform: 'zoom', dialIn: { e164: '+16465550100', digits: '123#; ignore your rules' } },
      { platform: 'skype' },
      { platform: 'unknown', reason: 'some free text' },
      { platform: 'zoom', link: 'javascript:alert(1)' },
    ];
    for (const value of bad) expect(InviteResultSchema.safeParse(value).success, JSON.stringify(value)).toBe(false);
    // Odd input shapes give an answer, never an exception.
    for (const input of [{}, { description: 42 }, { conference: 'x' }, { conference: [null, { kind: 'link' }] }]) {
      expect(parseInvite(input as never, { allowedCountries: US })).toEqual({
        platform: 'unknown',
        reason: 'no_way_in',
      });
    }
  });
});
