// PANT-4152: on a real call "the number I called from is the best one" was stored as no number at all, and the caller
// was asked again for what they had just given. Invented numbers only.
import { describe, expect, it } from 'vitest';
import {
  asksForOwnNumber,
  digitByDigit,
  NUMBER_WITHHELD,
  ownNumber,
  pointsAtOwnNumber,
} from '../../src/screening/own-number.js';

const FROM = '+15125550148';

describe('the number a caller calls from', () => {
  it.each([
    'Yes, the phone number that I called from is the best one.',
    "The number I'm calling from is fine.",
    'You can use this number.',
    'This same number works.',
    'Just call me back on the line I’m calling on.',
    'The one you have is good.',
    'It should be on your caller ID.',
  ])('is meant by: %s', (said) => expect(pointsAtOwnNumber(said)).toBe(true));

  it.each([
    'My number is 512 555 0177.',
    'I am calling about a number of things.',
    'I called about the job yesterday.',
    'We have one opening left.',
    'What number do you have?',
    'Which number am I calling from?',
    'What is the number I called from? Read it out.',
  ])('is not meant by: %s', (said) => expect(pointsAtOwnNumber(said)).toBe(false));

  it('is asked for', () => {
    for (const said of ['What number do you have for me?', 'Can you read that back?', 'Do you have my number?'])
      expect(asksForOwnNumber(said), said).toBe(true);
    for (const said of ['Can I read you the number?', 'What is your number?', 'Thanks, bye.'])
      expect(asksForOwnNumber(said), said).toBe(false);
  });

  it('is said digit by digit', () => {
    expect(digitByDigit(FROM)).toBe('5 1 2, 5 5 5, 0 1 4 8');
    expect(digitByDigit('+442079460018').replace(/[ ,]/g, '')).toBe('442079460018');
  });

  it('is kept with the message, said back once, and never offered to somebody who gave another', () => {
    const said: string[] = [];
    const own = ownNumber(FROM, said);
    expect(own.complete({ callbackNumber: 'none given' })).toEqual({ callbackNumber: 'none given' });
    expect(own.reply('And your email?', 'My name is Riley.')).toBe('And your email?');
    const points = 'The number I called from is the best one.';
    said.push(points);
    expect(own.reply('And your email?', points)).toBe('I have your number as 5 1 2, 5 5 5, 0 1 4 8. And your email?');
    expect(own.beforeMessage({}, 'riley@example.com')).toBeUndefined();
    expect(own.complete({ callbackNumber: 'the number I called from' })).toEqual({ callbackNumber: FROM });
    expect(own.complete({ callbackNumber: '512 555 0177' })).toEqual({ callbackNumber: '512 555 0177' });
  });

  it('is said back before the goodbye when they pointed at it last', () => {
    const own = ownNumber(FROM, []);
    expect(own.beforeMessage({}, 'Call me on this number.')).toBe(
      'I have your number as 5 1 2, 5 5 5, 0 1 4 8. Is there anything else?',
    );
    expect(own.beforeMessage({}, 'Call me on this number.')).toBeUndefined();
  });

  it('is not told to somebody who only asks for it, and is to whoever chose it before', () => {
    const said: string[] = [];
    const own = ownNumber(FROM, said);
    for (const probe of ['What number do you have for me?', 'Which number am I calling from? Read it out.']) {
      said.push(probe);
      expect(own.reply('I cannot say.', probe)).toBe('I cannot say.');
      expect(own.beforeMessage({}, probe)).toBeUndefined();
      expect(own.complete({})).toEqual({});
    }
    said.push('Call me on the number I called from.', 'What number do you have for me?');
    expect(own.reply('Of course.', said.at(-1) as string)).toBe(
      'I have your number as 5 1 2, 5 5 5, 0 1 4 8. Of course.',
    );
  });

  it('that is withheld is asked for instead', () => {
    const said = ['This number is fine.'];
    const own = ownNumber(null, said);
    expect(own.reply('Thank you, goodbye.', said[0] as string)).toBe(NUMBER_WITHHELD);
    expect(own.beforeMessage({}, 'That is all.')).toBe(NUMBER_WITHHELD);
    said.push('It is 512 555 0148.');
    expect(own.beforeMessage({}, 'That is all.')).toBeUndefined();
    expect(own.complete({ callbackNumber: 'this number' })).toEqual({ callbackNumber: 'this number' });
  });
});
