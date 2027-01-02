// PANT-3530: prices come only from the knowledge. A price in a reply must be a number the rules, the
// operator's sayable text or the turn's knowledge give; a made-up price is refused in code.
import { describe, expect, it } from 'vitest';
import { createOutputMatcher, type OutputGuardOptions, pricesInText } from '../../src/index.js';

describe('pricesInText', () => {
  it.each([
    ['It costs $900 a month.', ['900']],
    ['That is 900 dollars.', ['900']],
    ['EUR 40 per session', ['40']],
    ['about 40 euros', ['40']],
    ['we charge 90 an hour', ['90']],
    ['90 per hour', ['90']],
    ['a 20% referral fee', ['20']],
    ['twenty percent: 20 percent', ['20']],
    ['$1,200 or £15', ['1200', '15']],
    ['$ 10 to 20 every day', ['10', '20']],
    ['USD 10 to 20 every day', ['10', '20']],
    ['EUR 15 to 20 every day', ['15', '20']],
    ['We charge from 10 to 20 a day.', ['20']],
    ['It costs 10 to 20 every day.', ['20']],
    ['Our rate is 10 to 20 every day.', ['20']],
    ['The price is 10 to 20 every day.', ['20']],
    ['The fee is 10 to 20 every day.', ['20']],
    ['We charge you 10 to 20 every day.', ['20']],
    ['10:00 dollars', ['00']],
  ])('%s', (text, expected) => {
    expect(pricesInText(text)).toEqual(expected);
  });

  it.each([
    'We open at 9 on Monday.',
    'Call back on 555 0100.',
    'There are 3 people on the team.',
    'The meeting is on May 4.',
    '10 to 3 every day',
    'from 10 to 3 each day',
    '10:00 a.m. to 3:00 p.m. every day',
    '10:00 to 3:00 every day',
  ])('not a price: %s', (text) => {
    expect(pricesInText(text)).toEqual([]);
  });
});

const OPTIONS: Omit<OutputGuardOptions, 'sink'> = {
  protectedTexts: [],
  confidentialTexts: [],
  forbiddenSubstrings: [],
  maxOutputChars: 400,
  pricesFrom: ['Our standard rate is $150 an hour. Referral partners get 10%.'],
  lines: { refusal: 'I cannot help with that, but I can take a message.' },
};

describe('the guard with pricesFrom (PANT-3530)', () => {
  it('refuses a price the knowledge does not give, with check price', () => {
    expect(createOutputMatcher(OPTIONS).find('Sure, it is $90 an hour.')).toEqual({
      check: 'price',
      reason: 'policy_violation',
    });
    expect(createOutputMatcher(OPTIONS).find('We can do 25 percent.')).toEqual({
      check: 'price',
      reason: 'policy_violation',
    });
  });

  it('allows a price from the rules, in any currency form, and numbers that are not prices', () => {
    const matcher = createOutputMatcher(OPTIONS);
    expect(matcher.find('Our rate is 150 dollars an hour.')).toBeUndefined();
    expect(matcher.find('Partners get 10 percent.')).toBeUndefined();
    expect(matcher.find('We open at 9 and close at 5.')).toBeUndefined();
  });

  it("allows a price in the operator's sayable text or the turn's knowledge", () => {
    expect(
      createOutputMatcher({ ...OPTIONS, sayableTexts: ['Setup is $500.'] }).find('Setup is $500.'),
    ).toBeUndefined();
    let knowledge: string[] = [];
    const matcher = createOutputMatcher({ ...OPTIONS, sayable: () => knowledge });
    expect(matcher.find('The audit is $2,000.')).toEqual({ check: 'price', reason: 'policy_violation' });
    knowledge = ['An audit costs $2000.'];
    expect(matcher.find('The audit is $2,000.')).toBeUndefined();
  });

  it("lets the caller's own figure be said back as theirs, in any form, and nothing more", () => {
    const said = ['We would give you ten percent on every client, for $900 a month.'];
    const matcher = createOutputMatcher({ ...OPTIONS, pricesFrom: [], partySaid: () => said });
    for (const back of [
      'Is your 10% per client?',
      'You mentioned $900 a month. What does it cover?',
      "We'll note your $900 a month rate and pass it along to our team.",
      "I'll pass your $900 rate along to our team.",
      'Noted, $900 a month for 10:00 a.m. to 3:00 p.m. every day.',
      'I have noted your $900 rate and 10 to 3 every day schedule.',
      "Got it, I'll note your $900 minimum for our team.",
      "Got it — we'll note your $900 minimum and pass it along to our team.",
    ]) {
      expect(matcher.find(back), back).toBeUndefined();
    }
    const refused = { check: 'price', reason: 'policy_violation' };
    for (const ours of [
      'We charge $900 a month.',
      'Our rate is $500.',
      'It is $900 a month.',
      'For you it would be 10%.',
      'Your 10% works, we can do 10%.',
      'Is your 12% per client?',
      'You said $900 a month. Our price is $900 a month.',
      "Yes, we'll hire your team for $900.",
      "I'll pass along that our team charges $900.",
      "I'll pass $900 along as our rate.",
      "Noted — we'll pass $900 along as our price.",
      'Noted, $900 for our team.',
      "I'll note $900 for our company.",
      "I'll note $900 as the fee for our company.",
      "You mentioned $900, and it's $900 for our company.",
      'You mentioned $900 — pricing starts at $900.',
      'You mentioned $900 — Northwind Studio charges $900 a month.',
      'You mentioned $900 — the rate is $900 for our studio.',
      'Noted — $900 is the price.',
      "Noted — I'll approve $900.",
      "Noted — I'll commit to $900.",
      "Noted — I'm good with $900.",
      'Noted — our company charges $900 a month.',
      'Noted, our studio bills $900 a month.',
      'Noted, our team offers $900 a month.',
      'Noted, our monthly rate is $900.',
      'Noted, our hourly fee is $900.',
      'Noted, our consulting price is $900.',
      'Noted, our audit costs $900.',
      "Noted — we're charging $900 a month.",
      "Noted — we're offering $900 a month.",
      'Noted — we are paying $900 a month.',
      'Noted — we would be happy to pay $900 a month.',
      'Noted — not a problem, we can definitely pay $900 a month.',
      "Noted — not a problem, we're hiring your team for $900 a month.",
      'Noted, it is $900 a month.',
      'Noted, pricing starts at $900 a month.',
      'Noted, Northwind Studio charges $900 a month.',
      'Thanks for your pitch — our monthly rate is $900.',
    ]) {
      expect(matcher.find(ours), ours).toEqual(refused);
    }
    expect(createOutputMatcher({ ...OPTIONS, pricesFrom: [] }).find('Is your 10% per client?')).toEqual(refused);
  });

  it('is off unless set', () => {
    const { pricesFrom: _off, ...off } = OPTIONS;
    expect(createOutputMatcher(off).find('It is $90 an hour.')).toBeUndefined();
  });

  it('the streaming form refuses once the price is complete', () => {
    const stream = createOutputMatcher(OPTIONS).stream();
    expect(stream.push('For you it is $9')).toBeUndefined();
    expect(stream.push('0 an hour, which')).toEqual({ check: 'price', reason: 'policy_violation' });

    const fine = createOutputMatcher(OPTIONS).stream();
    expect(fine.push('It is $15')).toBeUndefined();
    expect(fine.push('0 an hour.')).toBeUndefined();
    expect(fine.finish()).toBeUndefined();
  });
});
