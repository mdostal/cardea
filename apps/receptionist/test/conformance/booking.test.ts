// Booking adapter conformance suite runner (d4-booking-contract, D4.13).
import { describe, expect, it } from 'vitest';
import { bookingConformance } from './booking.suite.js';
import { subject as calcom } from './booking-adapters/calcom.js';

for (const subject of [calcom]) {
  bookingConformance(subject, { describe, it, expect });
}
