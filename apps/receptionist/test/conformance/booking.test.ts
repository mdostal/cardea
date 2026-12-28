// Booking adapter conformance suite runner (d4-booking-contract, D4.13).
import { describe, expect, it } from 'vitest';
import { bookingConformance } from './booking.suite.js';
import { subject as calcom } from './booking-adapters/calcom.js';
import { subject as calendly } from './booking-adapters/calendly.js';
import { subject as google } from './booking-adapters/google.js';

for (const subject of [calcom, calendly, google]) {
  bookingConformance(subject, { describe, it, expect });
}
