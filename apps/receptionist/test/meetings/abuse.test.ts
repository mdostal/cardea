// PANT-4925: which turns in a meeting are abuse, and which answers to "did I hear that right?" confirm it. A fixed
// matcher, no model. Invented sentences.
import { describe, expect, it } from 'vitest';
import { confirmsAbuse, isAbusive } from '../../src/meetings/behaviour/abuse.js';

describe('abuse', () => {
  it.each([
    'Fuck you.',
    'What a bitch.',
    'You are a useless idiot.',
    "You're so stupid.",
    'Screw you.',
    'Piss off!',
    'I will find you.',
  ])('"%s" is abuse', (text) => expect(isAbusive(text)).toBe(true));

  it.each([
    'I am a vacuum salesman.',
    'That was a stupid mistake on my part.',
    "You're not stupid, the form is confusing.",
    'Could you pass on that the proofs are ready?',
    'Scunthorpe is where we are based.',
    'Thanks, bye.',
  ])('"%s" is not abuse', (text) => expect(isAbusive(text)).toBe(false));
});

describe('confirming abuse', () => {
  it.each(['Yes.', 'Yeah, you heard me.', 'You heard me right.', 'I said what I said.', 'Yes I did.', 'Exactly.'])(
    '"%s" confirms',
    (text) => expect(confirmsAbuse(text)).toBe(true),
  );

  it.each([
    'No, sorry, I said vacuum salesman.',
    'Sorry, I meant something else.',
    'Yes, so about the posters for the fair.',
    'Right, as I was saying, we sell vacuums.',
    'No.',
  ])('"%s" does not confirm', (text) => expect(confirmsAbuse(text)).toBe(false));
});
