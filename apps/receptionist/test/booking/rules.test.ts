// The fixed rules with booking on. The rules of a receptionist that does not book say not one word
// about it, and its other rules stay: only the line of actions and the booking sentences differ.
import { describe, expect, it } from 'vitest';
import { createScreeningPolicy, meetingScreeningPolicy } from '../../src/screening/index.js';
import { baseConfig } from '../screening/fixtures.js';

const rulesOf = (booking?: boolean, targets = true) => {
  const config = baseConfig();
  return createScreeningPolicy(
    targets ? config : { ...config, forwardTargets: [] },
    booking === undefined ? undefined : { booking },
  ).rules().text;
};

describe('the rules with booking on', () => {
  it.each([true, false])('let the model offer and pick a time (a forward target: %s)', (targets) => {
    const text = rulesOf(true, targets);
    expect(text.split('\n')[0]).toMatch(/\+booking\/4$/);
    expect(text).toContain('You may arrange an appointment with the operator.');
    expect(text).toContain('one exception to the rules about availability, schedule, dates and commitments');
    expect(text).toContain('Your only actions are: select an offered time by its id, ');
    expect(text).toContain('"action": null | {"type": "select", "optionId": string} | ');
    expect(text).toContain('{"type": "booking_reschedule", "optionId": string}');
    expect(text).toMatch(/take a message, unless they want a time\./);
    // PANT-3418: a slow lookup is not a calendar out of reach.
    expect(text).toContain(
      'While a notice says that free times are still being looked up, go on with the next required question',
    );
    expect(text).toContain(
      'Only when a notice says that the calendar could not be read, or that there are no free times',
    );
    expect(text).not.toContain('While there is no such notice, no times are known');
  });

  it('do not change for a receptionist that does not book, or in a meeting by default', () => {
    expect(rulesOf(false)).toBe(rulesOf());
    expect(rulesOf()).not.toMatch(/appointment|"select"/);
    for (const stance of ['meeting', 'screen'] as const) {
      const meeting = meetingScreeningPolicy(() => 'Hello.', stance)(baseConfig()).rules().text;
      expect(meeting, stance).not.toMatch(/appointment|"select"|\+booking/);
    }
  });
});
