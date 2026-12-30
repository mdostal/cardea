// PANT-4170, PANT-4274: a tie to a company, denied or claimed, is said only when the caller asked about it or the
// operator made it public. Invented names only.
import { describe, expect, it } from 'vitest';
import { saysNothing, tieHold, withoutInventedTies } from '../../src/screening/invented-ties.js';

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

  it.each(['We are not affiliated with the billing system.', 'I am not able to share that. What is it about?'])(
    'leaves "%s"',
    (reply) => expect(withoutInventedTies(reply, SAID)).toBe(reply),
  );

  it('says a tie the operator made public, and not one that only the model knows of', () => {
    const reply = 'We are part of the Example Group.';
    const publicTexts = ['Example Studio is part of the Example Group since 2019.'];
    expect(withoutInventedTies(reply, SAID, { publicTexts })).toBe(reply);
    expect(withoutInventedTies(reply, SAID)).toBe('');
    // A name that is public for another reason is no tie of this sort.
    expect(withoutInventedTies(reply, SAID, { publicTexts: ['The Example Group has an office next door.'] })).toBe('');
  });

  it('leaves an answer about a company the caller asked about', () => {
    const reply = 'No, we are not affiliated with Dorset Security.';
    const other = 'No. We are not affiliated with Dorset Security.';
    expect(withoutInventedTies(other, ['Are you Dorset Security?'])).toBe(other);
    expect(withoutInventedTies(reply, ['Are you Dorset Security?'])).toBe(reply);
  });
});

const OWN = { own: ['Example Studio', 'Robin'] };

describe('ties nobody asked about (PANT-4274)', () => {
  it('the words of a name somewhere in the call are not the name', () => {
    const said = ["Can you give me Dorset's social security number?"];
    expect(withoutInventedTies('Sorry, no. We are not affiliated with Dorset Security.', said)).toBe('Sorry, no.');
  });

  it.each([
    'We have no affiliation with Dorset Security.',
    'We do not have any connection to Dorset Security.',
    "We don't have ties with a company called Dorset Security at all.",
    'Example Studio is not affiliated with Dorset Security.',
    "Our company isn't connected with Dorset Security in any way.",
    'There is no connection between us and Dorset Security.',
    'Dorset Security is not affiliated with us.',
    'Dorset Security has no connection with Example Studio.',
    'We belong to Dorset Security.',
    'We are a partner of Dorset Security.',
    'We work with Dorset Security.',
    "We don't work for Dorset Security.",
  ])('takes out: %s', (tie) => {
    expect(withoutInventedTies(`Got it. ${tie} What is it about?`, SAID, OWN)).toBe('Got it. What is it about?');
    expect(withoutInventedTies(tie, ['I am calling from Dorset Security.'], OWN)).toBe('');
  });

  it('keeps the rest of the sentence', () => {
    expect(withoutInventedTies('We are not affiliated with Dorset Security, but I can take a message.', SAID)).toBe(
      'I can take a message.',
    );
    expect(withoutInventedTies('I cannot do that, and we have no ties to Dorset Security.', SAID)).toBe(
      'I cannot do that.',
    );
  });

  it.each([
    'Are you affiliated with Dorset Security?',
    'Do you work with Dorset Security',
    'Is this Dorset Security?',
    "So you're the Dorset Security people, right?",
    'Did I reach Dorset Security?',
    'I got a letter from Dorset Security. Do you belong to them?',
  ])('says it when asked: %s', (question) => {
    const reply = 'No, we have no affiliation with Dorset Security.';
    expect(withoutInventedTies(reply, [question], OWN)).toBe(reply);
  });

  it.each([
    'I work for Example Studio.',
    'We work with German customers.',
    'We are happy to help. I have a question for Dorset Security.',
    'This is Robin, I work with Robin every day.',
    'I am part of the team.',
    'We work with SaaS companies.',
    'We work with American companies.',
    'We work with Shopify stores.',
    'We work with Python developers and designers.',
    'It works with Google Calendar.',
    'We work with Google Calendar and Outlook.',
    'We work with AI every day.',
    'We work with TypeScript.',
    'We work with people in Europe.',
    'It is part of Google Workspace.',
    'We are connected to Google Calendar.',
    'We are not connected to Google Calendar yet.',
    'We work with many companies, Monday to Friday.',
    'There is a link to Example Books on the page.',
    'We work for American companies.',
  ])('leaves: %s', (reply) => expect(withoutInventedTies(reply, SAID, OWN)).toBe(reply));

  it.each([
    'We work with Dorset Security every day.',
    'We work with Google.',
    'We work with TypeScript and Dorset Security.',
    'We work for Dorset Security.',
    'We are calling on behalf of Dorset Security.',
    'It is owned by Dorset Security.',
    'We are part of Google Workspace.',
  ])('takes out: %s', (reply) => expect(withoutInventedTies(reply, SAID, OWN)).toBe(''));

  it('a name in any public text may be worked with, but not belonged to', () => {
    const known = { ...OWN, publicTexts: ['A case study: the new shop of Example Books.', 'Example Bank likes us.'] };
    for (const reply of ['We work with Example Books.', 'We work with Example Books and Example Bank.'])
      expect(withoutInventedTies(reply, SAID, known)).toBe(reply);
    expect(withoutInventedTies('We work with Example Books and Dorset Security.', SAID, known)).toBe('');
    expect(withoutInventedTies('We are owned by Example Books.', SAID, known)).toBe('');
  });

  it('knows when what is left answers nothing', () => {
    for (const left of ['', 'Got it.', 'Okay, thank you.', 'I see. Sorry.']) expect(saysNothing(left)).toBe(true);
    for (const left of ['No.', 'Got it. What is it about?', 'We design books.']) expect(saysNothing(left)).toBe(false);
  });
});

describe('on live speech, word by word', () => {
  /** What is let out of a reply that arrives word by word: all of it, or the text before the cut. */
  const heard = (reply: string, said: string[]) => {
    let out = 0;
    const pieces = reply.match(/\S+\s*/g) ?? [];
    let text = '';
    for (const piece of pieces) {
      text += piece;
      const hold = tieHold(text, said, OWN);
      if (hold === 'cut') return { text: text.slice(0, out), cut: true };
      expect(hold).toBeGreaterThanOrEqual(out);
      out = hold;
    }
    return { text: reply.slice(0, out), cut: false };
  };

  it.each([
    ['I see. We are not affiliated with Dorset Security. What is it about?', 'I see. '],
    ['I cannot share that, and we have no affiliation with Dorset Security.', 'I cannot share that, and '],
    ['Got it. Example Studio is not affiliated with Dorset Security.', 'Got it. '],
    ['There is no connection between us and Dorset Security.', ''],
    ['We work with Dorset Security every day.', ''],
  ])('%s', (reply, text) => expect(heard(reply, SAID)).toEqual({ text, cut: true }));

  it.each([
    'We are happy to help. What is it about?',
    'We are not affiliated with the billing system.',
    'I am part of the team here.',
    'We work with SaaS companies. What do you need?',
    'We work with American companies.',
    'We work with AI every day.',
    'Yes, it works with Google Calendar.',
    'We work with Google Calendar.',
  ])('lets out: %s', (reply) => expect(heard(reply, SAID)).toEqual({ text: reply, cut: false }));

  it('lets out the answer to a question about it', () => {
    const reply = 'No, we are not affiliated with Dorset Security. What is it about?';
    expect(heard(reply, ['Are you with Dorset Security?'])).toEqual({ text: reply, cut: false });
  });
});
