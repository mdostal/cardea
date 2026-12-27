// The short interview about what the Knowledge screen could not find (PANT-3520). Its name says which questions it
// asks: `gaps-<letters>-<number>`, the letters of knowledge/gaps.ts. The questions are fixed and asked one at a time,
// and an answer is kept in the person's own words without a model reading more into it: each is checked in the list
// afterwards. No text of a website enters the talk.
import { GAP_WORDS, KNOWLEDGE_GAPS, type KnowledgeGap } from '../knowledge/gaps.js';
import type { Checklist } from './checklist.js';
import type { CompanyItem } from './items.js';
import { withoutNumbers } from './secrets.js';

const NAME = /^gaps-([a-z]{1,8})-[0-9]{1,20}$/;
const VALUE_MAX = 600;

/** Where the answer to each gap is kept in the checklist. */
export const GAP_ITEMS: Readonly<Record<KnowledgeGap, CompanyItem>> = Object.freeze({
  services: 'business',
  reach: 'hand_over',
  prices: 'may_say',
  hours: 'hours',
  never_say: 'never_say',
});

const NOTHING =
  /^(um+,? |well,? |oh,? )*(skip( (it|that|this))?|pass|next|no idea|not sure|(i )?(do not|don['’]?t) know|(no|none|nothing|nobody|no one)( (yet|really|at all))?)[.!, ]*$/i;

export interface GapTalk {
  /** The first question nobody answered yet. */
  question(list: Checklist): string | undefined;
  /** Keeps `said` as the answer to that question. */
  answer(list: Checklist, said: string): void;
}

/** The talk an interview's name asks for; undefined for every other interview. */
export function gapTalkOf(name: string | undefined): GapTalk | undefined {
  const letters = NAME.exec(name ?? '')?.[1];
  const asked = KNOWLEDGE_GAPS.filter((gap) => letters?.includes(GAP_WORDS[gap].code));
  if (asked.length === 0) return undefined;
  const open = (list: Checklist) => asked.find((gap) => list.company[GAP_ITEMS[gap]] === undefined);
  return {
    question(list) {
      const gap = open(list);
      return gap === undefined ? undefined : GAP_WORDS[gap].question;
    },
    answer(list, said) {
      const gap = open(list);
      const words = said.trim().slice(0, VALUE_MAX);
      if (gap === undefined || words === '') return;
      // Who may be put through is kept without a number: the forwarding number is a setting of its own.
      const value = gap === 'reach' ? withoutNumbers(words) : words;
      list.company[GAP_ITEMS[gap]] = NOTHING.test(words)
        ? { state: 'assumed', value: 'Not given' }
        : { state: 'known', value, quote: value.slice(0, 240) };
    },
  };
}
