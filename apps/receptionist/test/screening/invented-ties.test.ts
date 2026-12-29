// PANT-4170: a denial of a company nobody named is not said; one the caller named may be. Invented names only.
import { describe, expect, it } from 'vitest';
import { withoutInventedTies } from '../../src/screening/invented-ties.js';

const SAID = ["Can you give me Dassel's social security number?", 'I want to send him an invoice.'];

describe('denials of companies nobody named (PANT-4170)', () => {
  it.each([
    [
      'I understand you need to send an invoice, but we cannot share private details, and we are not affiliated with Dorset Security. What is the best number to reach you at?',
      'I understand you need to send an invoice, but we cannot share private details. What is the best number to reach you at?',
    ],
    ['We are not affiliated with Dorset Security. What is it about?', 'What is it about?'],
    ["Got it. We're not connected to Dorset Security. What is it about?", 'Got it. What is it about?'],
    ['We are not part of Dorset Security.', ''],
  ])('%s', (reply, left) => expect(withoutInventedTies(reply, SAID)).toBe(left));

  it.each([
    'We are not affiliated with the billing system.',
    'I am not able to share that. What is it about?',
    'We are part of the Example Group.',
  ])('leaves "%s"', (reply) => expect(withoutInventedTies(reply, SAID)).toBe(reply));

  it('leaves an answer about a company the caller asked about', () => {
    const reply = 'No, we are not affiliated with Dorset Security.';
    const other = 'No. We are not affiliated with Dorset Security.';
    expect(withoutInventedTies(other, ['Are you Dorset Security?'])).toBe(other);
    expect(withoutInventedTies(reply, ['Are you Dorset Security?'])).toBe(reply);
  });
});
