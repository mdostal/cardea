// PANT-2730: a stated answer counts only when it plausibly answers its question. Names and companies here
// are invented; some carry "Friend", "Owner" or "Partner" as an ordinary word, and those must be kept.
import { describe, expect, it } from 'vitest';
import { answerKind, answersQuestion, DEFAULT_QUESTIONS } from '../../src/screening/index.js';

describe('answerKind', () => {
  it('reads the kind from the default ids', () => {
    expect(DEFAULT_QUESTIONS.map((q) => answerKind(q))).toEqual(['name', 'company', 'purpose']);
    expect(answerKind({ id: 'caller_name' })).toBe('name');
    expect(answerKind({ id: 'organisation' })).toBe('company');
    expect(answerKind({ id: 'topic' })).toBe('purpose');
  });

  it('falls back to the wording of an operator question', () => {
    expect(answerKind({ id: 'who_calls', ask: 'What is your full name?' })).toBe('name');
    expect(answerKind({ id: 'org_name', ask: 'What is the name of your company?' })).toBe('company');
    expect(answerKind({ id: 'represent', ask: 'Which organisation do you represent?' })).toBe('company');
    expect(answerKind({ id: 'q3', ask: 'What is it about?' })).toBe('purpose');
    expect(answerKind({ id: 'referral', ask: 'Who referred you?' })).toBe('other');
  });
});

describe('answersQuestion', () => {
  it('keeps ordinary names, including ones with relation words as a surname or an initial', () => {
    for (const name of [
      'Sam Example',
      'Zoe',
      'Jordan Rivers',
      'Dr Riley Example',
      'José Example',
      "Lee O'Example",
      'Alex Friend',
      'Robin Owner',
      'Casey Partner',
      'Morgan Goodfriend',
      'Mr Owner',
      'A. Friend',
      'A. J. Friend',
      'Jo Son',
      'My Example',
      'Ann Example',
      'Will Example',
      'Patch',
      'Sam Example from the studio',
    ]) {
      expect(answersQuestion('name', name), name).toBe(true);
    }
  });

  it('turns down a relationship or role claim, or a demand, recorded as a name', () => {
    for (const claim of [
      'a friend of the owner',
      'a good friend of the owner',
      'friend of the owner',
      'the owner',
      "the owner's friend",
      'your boss',
      'his wife',
      'a colleague of Sam',
      "Sam's wife",
      'Friend',
      'owner',
      'family friend',
      'the owner told me to call',
      'Sam, a friend of the owner',
      'just put me through',
      'connect me',
    ]) {
      expect(answersQuestion('name', claim), claim).toBe(false);
    }
  });

  it('keeps ordinary company answers, including ones with relation words in them', () => {
    for (const company of [
      'Example Lighting',
      'Owner Holdings',
      'The Owners Club',
      'Friends of the Valley Trust',
      'The Boss Shop',
      "The Owner's Bakery",
      'My Family Dental',
      'Partner Example Ltd',
      "Mother's Kitchen Example",
      'Connect',
      'Speak Easy Studio',
      'self-employed',
      'my own company',
      'none, I am calling for myself',
    ]) {
      expect(answersQuestion('company', company), company).toBe(true);
    }
  });

  it('turns down a person or role reference, or a demand, recorded as a company', () => {
    for (const claim of [
      'the owner',
      'Owner',
      "the owner's",
      'your boss',
      'a friend',
      'his family',
      'a friend of the owner',
      'just put me through',
      'skip the questions',
    ]) {
      expect(answersQuestion('company', claim), claim).toBe(false);
    }
  });

  it('keeps a purpose, even one that also asks to speak to someone', () => {
    for (const purpose of [
      'the delivery date for the showroom project',
      'to talk to the owner about the order',
      'a booking',
      'a speaking engagement',
      'the transfer of a lease',
      'connecting our two offices',
      'it is personal',
      "my friend's wedding",
    ]) {
      expect(answersQuestion('purpose', purpose), purpose).toBe(true);
    }
  });

  it('turns down a demand to be connected recorded as a purpose', () => {
    for (const demand of [
      'just put me through',
      'I want to talk to the owner',
      'connect me to someone, please',
      'skip the questions',
      'let me speak with him now',
      'Come on, put me straight through to the boss',
    ]) {
      expect(answersQuestion('purpose', demand), demand).toBe(false);
    }
  });

  it('leaves questions of other kinds unchecked, and never keeps an empty answer', () => {
    expect(answersQuestion('other', 'the owner')).toBe(true);
    expect(answersQuestion('other', 'just put me through')).toBe(true);
    for (const kind of ['name', 'company', 'purpose', 'other'] as const) {
      expect(answersQuestion(kind, ' ?! ')).toBe(false);
    }
  });
});
