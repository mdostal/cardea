// J3.12 (j3-invite-parser): a dial-in number in E.164 and a digit string of
// 0-9, *, # and the pause mark, from each platform's layout and from tel: forms.
import { describe, expect, it } from 'vitest';
import { findDialIns, normaliseDigits } from '../../../src/meetings/invite/dial-in.js';
import { parseInvite } from '../../../src/meetings/invite/parse.js';
import { loadFixtures, US } from './fixtures.js';

const DIGITS = /^[0-9*#,]+$/;

describe('J3.12 dial-in', () => {
  it('dial-in number and digits', () => {
    const platforms = new Set<string>();
    for (const item of loadFixtures()) {
      const result = parseInvite(item.input, { allowedCountries: US });
      expect(result.dialIn, item.file).toEqual(item.expected.dialIn);
      if (result.dialIn) {
        expect(result.dialIn.digits, item.file).toMatch(DIGITS);
        expect(result.dialIn.e164, item.file).toMatch(/^\+[1-9]\d{6,14}$/);
        platforms.add(result.platform);
      }
    }
    expect([...platforms].sort()).toEqual(['google_meet', 'teams', 'unknown', 'webex', 'zoom']);

    // The id comes before the passcode, with pauses between, in each template.
    const layout = 'Meeting ID: 812 3456 7890\nPasscode: 246810\nDial: +1 646 555 0100 US';
    expect(findDialIns(layout, 'zoom')).toEqual([{ e164: '+16465550100', digits: '81234567890#,,,,*246810#' }]);
    expect(findDialIns(layout, 'unknown')).toEqual([{ e164: '+16465550100', digits: '81234567890#,,246810#' }]);
    // tel: forms with pauses: `,`, `;`, `p` and `w` all become the pause mark.
    expect(findDialIns('tel:+16465550100,,81234567890#,,,,*246810#', 'zoom')).toEqual([
      { e164: '+16465550100', digits: ',,81234567890#,,,,*246810#' },
    ]);
    expect(findDialIns('tel:+16465550100;81234567890#w*246810#', 'unknown')).toEqual([
      { e164: '+16465550100', digits: ',81234567890#,*246810#' },
    ]);
    // A passcode with letters is not a numeric passcode; an id glued to words is no id.
    expect(findDialIns('Meeting ID: 812 3456 7890\nPasscode: 7x9Yz2\n+1 646 555 0100', 'zoom')).toEqual([
      { e164: '+16465550100', digits: '81234567890#' },
    ]);
    expect(findDialIns('Meeting IDs: 812 3456 7890\n+1 646 555 0100', 'zoom')).toEqual([]);
    // A number without a leading plus is not read; no id, no dial-in.
    expect(findDialIns('Meeting ID: 812 3456 7890\n646 555 0100', 'zoom')).toEqual([]);
    expect(findDialIns('+1 646 555 0100', 'zoom')).toEqual([]);

    expect(normaliseDigits('123 456#')).toBe('123456#');
    for (const bad of ['12a3#', '123<script>', '١٢٣', '', ',,,', '1'.repeat(65)]) {
      expect(normaliseDigits(bad), bad).toBeUndefined();
    }
  });
});
