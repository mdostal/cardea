// PANT-3762: a caller words a question differently from the fact that answers it. Invented text only.
import { describe, expect, it } from 'vitest';
import { bestMatches } from '../../src/knowledge/relevance.js';

const entry = (id: string, title: string, body: string) => ({ id, title, body });
const FACTS = [
  entry('list', 'How much does it cost to list my venue?', 'Listing is free. A small commission is taken on bookings.'),
  entry('why', 'I own a venue. Why should I list it?', 'Planners find you, and bookings run by themselves.'),
  entry('cancel', 'What if I need to cancel my reservation?', 'Each venue sets its own cancellation policy.'),
  entry('access', 'Accessibility', 'The app follows the usual accessibility guidelines.'),
  entry('pay', 'How do payments work?', 'Venue owners receive payouts a few days after the event.'),
  entry('privacy', 'Is my data secure?', 'Your data is encrypted and never shared.'),
  entry('hours', 'Opening hours', 'Weekdays from nine to five.'),
];
const first = (words: string, facts = FACTS) => bestMatches(words, facts).map(({ id }) => id);

describe('bestMatches', () => {
  it.each([
    ['rates list bar', 'list'],
    ['refund call off party', 'cancel'],
    ['blind people use', 'access'],
    ['venue owners money', 'pay'],
    ['information safe', 'privacy'],
    ['open Friday', 'hours'],
  ])('%s finds %s among the first three', (words, id) => {
    expect(first(words).slice(0, 3)).toContain(id);
  });

  it('puts the word itself before a word that only means the same', () => {
    const facts = [entry('kin', 'Fees', 'What we ask for.'), entry('itself', 'Prices', 'What we ask for.')];
    expect(first('price', facts)).toEqual(['itself', 'kin']);
  });

  it('leaves out what matches nothing, and says the same thing once', () => {
    expect(first('zebra')).toEqual([]);
    const hours = entry('hours', 'Opening hours', 'Weekdays from nine to five.');
    expect(first('opening', [hours, { ...hours, id: 'hours-again' }])).toEqual(['hours']);
  });
});
