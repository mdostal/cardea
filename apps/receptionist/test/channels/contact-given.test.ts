// PANT-4102: the number and email a caller gives before a put-through are kept for the conversation after it.
import { expect, it } from 'vitest';
import { contactGiven } from '../../src/channels/host.js';

it('keeps the last number, with its extension, and the last email in the caller’s own words', () => {
  expect(contactGiven(['Hello, it is about the role.'])).toEqual({});
  expect(
    contactGiven([
      'Call me on 212-555-0100, or write to old@example.com.',
      'No, better on 973 555 0148 extension 4417, or riley@example.com.',
      'Thanks, bye.',
    ]),
  ).toEqual({ phone: '973 555 0148 extension 4417', email: 'riley@example.com' });
  expect(contactGiven(['(512) 555-0177 x22 please']).phone).toBe('(512) 555-0177 x22');
});

it('takes no year, price or short number for a phone number', () => {
  expect(contactGiven(['We started in 2019 with 40 people and 1,500 customers.'])).toEqual({});
});
