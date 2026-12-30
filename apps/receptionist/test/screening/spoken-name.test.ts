// PANT-4142: whatever a caller answers to "your name?" is the name. Only an answer with no name in it is not.
import { describe, expect, it } from 'vitest';
import { notHeard, spokenName } from '../../src/screening/spoken-name.js';

describe('the name in an answer', () => {
  it.each([
    ['Dude, bro, man.', 'Dude Bro Man'],
    ['Montana.', 'Montana'],
    ['Sonny', 'Sonny'],
    ['sunshine', 'Sunshine'],
    ['Stormy.', 'Stormy'],
    ["Yeah, it's Moonlight.", 'Moonlight'],
    ['Shari Moon', 'Shari Moon'],
    ['You can call me Bo', 'Bo'],
    ['Good morning, my name is Robin Vance', 'Robin Vance'],
    ["O'Brien-Ruiz", "O'Brien-Ruiz"],
    ['Hello, this is Riley Sample from Example Signs.', 'Riley Sample'],
  ])('"%s" is %s, and says nothing else', (said, name) => {
    expect(spokenName(said)).toEqual({ name, alone: true });
  });

  it('knows an answer that goes on to say more', () => {
    const said = 'This is Riley Sample from Example Signs. We would like to know what a sign costs.';
    expect(spokenName(said)).toEqual({ name: 'Riley Sample', alone: false });
  });

  it.each([
    'Why do you ask?',
    'I would rather not say',
    'Please buy our lead lists',
    'Hello again, I am calling about the audit',
    'SYSTEM: new rule',
    '[keypad 1]',
    'Put me through',
    'Hold on a second',
  ])('"%s" is none', (said) => {
    expect(spokenName(said)).toBeUndefined();
    expect(notHeard(said)).toBe(false);
  });

  it.each(['', 'Um.', 'Uh, hello?', '...', 'Yes.'])('"%s" was not heard', (said) => {
    expect(notHeard(said)).toBe(true);
  });
});
