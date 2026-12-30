// PANT-4497 - Given a guest in another time zone, When the operator reads a booking, Then the guest's zone never
// stands beside the operator's own hour: the guest's hour does.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { guestTime } from '../src/records/text';

describe('the time beside a booking', () => {
  beforeEach(() => vi.stubEnv('TZ', 'America/Chicago'));
  afterEach(() => vi.unstubAllEnvs());

  it('says the hour the guest sees when it is another one', () => {
    expect(guestTime('2027-01-01T15:00:00.000Z', 'Europe/Paris')).toMatch(/^4:00\sPM for the guest \(.+\)$/);
  });

  it('names the day too when the guest is on another one', () => {
    expect(guestTime('2027-01-01T20:00:00.000Z', 'Asia/Tokyo')).toMatch(/^Sat, 5:00\sAM for the guest \(.+\)$/);
  });

  it('only names the zone when both clocks show the same', () => {
    expect(guestTime('2027-01-01T15:00:00.000Z', 'America/Chicago')).toBe('Central Time');
  });

  it('does not put an unknown zone beside the hour as if it belonged to it', () => {
    expect(guestTime('2027-01-01T15:00:00.000Z', 'Nowhere/Land')).toBe("The guest's time zone: Nowhere/Land");
  });
});
