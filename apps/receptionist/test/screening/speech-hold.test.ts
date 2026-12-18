// PANT-3009: the re-ask check on a speech-to-speech path. How much of a streamed reply's transcript may be
// released while some screening questions are held back (answered by the card, or let go), and when the
// reply is cut instead.
import { describe, expect, it } from 'vitest';
import { parseScreeningConfig, speechHold } from '../../src/screening/index.js';
import { baseConfig, baseInput } from './fixtures.js';

const config = baseConfig();
const held = (...ids: string[]) => new Set(ids);

describe('PANT-3009 speechHold', () => {
  it('releases everything when nothing is held', () => {
    for (const text of ['Which compa', 'And ', 'Which company are you with?']) {
      expect(speechHold(config, held(), text)).toBe(text.length);
    }
  });

  it('cuts a finished sentence that asks only held questions', () => {
    expect(speechHold(config, held('company'), 'Noted. Which company are you with?')).toBe('cut');
    expect(speechHold(config, held('name', 'company'), 'Who are you with?')).toBe('cut'); // It reads as both.
    expect(speechHold(config, held('name'), 'Thanks. May I have your name?')).toBe('cut');
    // The rest of the reply does not matter: the cut ends the turn at the question.
    expect(speechHold(config, held('company'), 'Which company are you with? Take your time.')).toBe('cut');
  });

  it('keeps a sentence that also asks a question still open, or asks nothing held', () => {
    const both = 'Could I have your name and the company you are with?';
    expect(speechHold(config, held('company'), both)).toBe(both.length);
    const other = 'Is there anything else? ';
    expect(speechHold(config, held('company'), other)).toBe(other.length);
    const stated = 'Your company is noted. ';
    expect(speechHold(config, held('company'), stated)).toBe(stated.length);
  });

  it('holds a sentence still arriving from its start while it could become a held question', () => {
    expect(speechHold(config, held('company'), 'Noted. Which compa')).toBe('Noted. '.length);
    expect(speechHold(config, held('company'), 'Noted. And ')).toBe('Noted. '.length);
    expect(speechHold(config, held('company'), 'Noted. Thanks, so ')).toBe('Noted. '.length);
    expect(speechHold(config, held('company'), 'Noted. Your company')).toBe('Noted. '.length);
    expect(speechHold(config, held('company'), 'I will tell them how ')).toBe(0);
  });

  it('releases a statement still arriving up to its last whole word', () => {
    expect(speechHold(config, held('company'), 'I will pass that on to the te')).toBe(
      'I will pass that on to the '.length,
    );
    expect(speechHold(config, held('company'), 'Noted. I will pass ')).toBe('Noted. I will pass '.length);
  });

  it("tells an operator's own question by its words", () => {
    const budget = parseScreeningConfig({
      ...baseInput(),
      questions: [...baseInput().questions, { id: 'budget', ask: 'What budget do you have in mind?', required: false }],
    });
    expect(speechHold(budget, held('budget'), 'Roughly what budget is it?')).toBe('cut');
    expect(speechHold(budget, held('budget'), 'The budget can wait. ')).toBe('The budget can wait. '.length);
  });
});
