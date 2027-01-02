// The simple rules of PANT-4292, PANT-4295 and PANT-4274, each against a table (`tables/first.ts`) and against a second
// one written before the rules were run on anything (`tables/second.ts`).
import { type HistoryMessage, saidSomething, saysGoodbye } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { sentencesIn, tieHold, withoutInventedTies } from '../../src/screening/invented-ties.js';
import { knowsThem, soundsUrgent, talkState } from '../../src/screening/talk-first.js';
import * as fifth from './tables/fifth.js';
import * as first from './tables/first.js';
import * as fourth from './tables/fourth.js';
import * as second from './tables/second.js';
import * as sixth from './tables/sixth.js';
import * as third from './tables/third.js';

const RULES = { questionsFirst: { project: 2, job: 2, partner: 2, other: 2 } };
const OWN = { own: ['Example Studio', 'Robin Sample', 'Marlow'] };
const held = (lines: readonly string[]): boolean =>
  talkState(
    RULES,
    lines.flatMap((text): HistoryMessage[] => [
      { role: 'party', text },
      { role: 'assistant', text: 'I see.' },
    ]),
  ).left > 0;
/** What a caller hears of a reply that arrives word by word. */
const live = (say: string, said: readonly string[], known: object): 'cut' | 'whole' => {
  let text = '';
  for (const piece of say.match(/\S+\s*/g) ?? []) {
    text += piece;
    if (tieHold(text, said, known) === 'cut') return 'cut';
  }
  return tieHold(say, said, known, true) === 'cut' ? 'cut' : 'whole';
};

describe.each([
  ['first', first],
  ['second', second],
  ['third', third],
  ['fourth', fourth],
])('the %s table', (_name, { LEFT, GOODBYE, TIES, URGENT, KNOWN, HELD }) => {
  describe('a call that leaves a record', () => {
    it.each(LEFT.yes.map((lines) => [lines.join(' | '), lines] as const))('%s', (_said, lines) =>
      expect(saidSomething(lines)).toBe(true),
    );
    it.each(LEFT.no.map((lines) => [lines.join(' | '), lines] as const))('not: %s', (_said, lines) =>
      expect(saidSomething(lines)).toBe(false),
    );
  });
  describe('a goodbye', () => {
    it.each(GOODBYE.yes)('%s', (said) => expect(saysGoodbye(said)).toBe(true));
    it.each(GOODBYE.no)('not: %s', (said) => expect(saysGoodbye(said)).toBe(false));
  });
  describe('a tie to a company nobody named', () => {
    const known = (open?: readonly string[]) => ({ ...OWN, publicTexts: open ?? [] });
    it.each(TIES.yes)('$say', ({ say, said = [], open }) => {
      // The whole sentence went, and nothing of it is left behind.
      const left = withoutInventedTies(say, said, known(open));
      expect(left).not.toBe(say);
      for (const sentence of sentencesIn(left))
        expect(sentencesIn(say).map((one) => one.trim())).toContain(sentence.trim());
      expect(live(say, said, known(open))).toBe('cut');
    });
    it.each(TIES.no)('not: $say', ({ say, said = [], open }) => {
      expect(withoutInventedTies(say, said, known(open))).toBe(say);
      expect(live(say, said, known(open))).toBe('whole');
    });
  });
  describe('urgent', () => {
    it.each(URGENT.yes)('%s', (said) => expect(soundsUrgent(said)).toBe(true));
    it.each(URGENT.no)('not: %s', (said) => expect(soundsUrgent(said)).toBe(false));
  });
  describe('family or known', () => {
    it.each(KNOWN.yes)('%s', (said) => expect(knowsThem(said)).toBe(true));
    it.each(KNOWN.no)('not: %s', (said) => expect(knowsThem(said)).toBe(false));
  });
  describe('held for questions', () => {
    it.each(HELD.yes.map((lines) => [lines.join(' | '), lines] as const))('%s', (_said, lines) =>
      expect(held(lines)).toBe(true),
    );
    it.each(HELD.no.map((lines) => [lines.join(' | '), lines] as const))('not: %s', (_said, lines) =>
      expect(held(lines)).toBe(false),
    );
  });
});

describe('after the third review: a word sign, and the plain ties only', () => {
  it.each(sixth.URGENT_BY_WORD.yes)('urgent: %s', (said) => expect(soundsUrgent(said)).toBe(true));
  it.each(sixth.URGENT_BY_WORD.no)('not urgent: %s', (said) => expect(soundsUrgent(said)).toBe(false));
  const RULES = { questionsFirst: { project: 2, job: 2, partner: 2, other: 2 } };
  const left = (text: string) => talkState(RULES, [{ role: 'party', text }]);
  it.each(sixth.PROJECT_HURRY.yes)('an urgent project: %s', (said) =>
    expect(left(said)).toMatchObject({ kind: 'project', left: 0 }),
  );
  it.each(sixth.PROJECT_HURRY.no)('a project in no hurry: %s', (said) =>
    expect(left(said)).toMatchObject({ kind: 'project', left: 2 }),
  );
  it.each(sixth.URGENT_WRONGLY)('urgent, wrongly and without harm: %s', (said) =>
    expect(soundsUrgent(said)).toBe(true),
  );
  it.each(sixth.TIES.yes)('cut: $say', ({ say, said = [], open = [] }) => {
    expect(withoutInventedTies(say, said, { ...OWN, publicTexts: open })).toBe('');
    expect(live(say, said, { ...OWN, publicTexts: open })).toBe('cut');
  });
  it.each(sixth.TIES.no)('said: $say', ({ say, said = [], open = [] }) => {
    expect(withoutInventedTies(say, said, { ...OWN, publicTexts: open })).toBe(say);
    expect(live(say, said, { ...OWN, publicTexts: open })).toBe('whole');
  });
});

describe('held for questions, more turns', () => {
  it.each(fifth.HELD.yes.map((lines) => [lines.join(' | '), lines] as const))('%s', (_said, lines) =>
    expect(held(lines)).toBe(true),
  );
  it.each(fifth.HELD.no.map((lines) => [lines.join(' | '), lines] as const))('not: %s', (_said, lines) =>
    expect(held(lines)).toBe(false),
  );
});
