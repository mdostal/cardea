// What callers will ask that nothing in the checked list answers (PANT-3520). Each gap has a letter: a spoken
// interview named `gaps-<letters>-<number>` asks about exactly these and nothing else (intake/gap-talk.ts).
import type { Fact } from './facts-store.js';

export const KNOWLEDGE_GAPS = ['services', 'reach', 'prices', 'hours', 'never_say'] as const;
export type KnowledgeGap = (typeof KNOWLEDGE_GAPS)[number];

export const GAP_WORDS: Readonly<Record<KnowledgeGap, { code: string; question: string }>> = Object.freeze({
  services: { code: 's', question: 'What do you offer?' },
  reach: { code: 'r', question: 'Who may be put through to you?' },
  prices: { code: 'p', question: 'Which prices may callers hear?' },
  hours: { code: 'h', question: 'When are you open?' },
  never_say: { code: 'n', question: 'What must it never say?' },
});

const HOURS = /\b(hours|open(ing)?)\b/i;
const PRICES = /\b(pric(e|es|ing)|costs?|fees?|rates?)\b/i;

export function gapsIn(
  facts: readonly Pick<Fact, 'group' | 'use' | 'title' | 'state'>[],
  others: readonly { kind: string; title: string }[],
): { id: KnowledgeGap; code: string; question: string }[] {
  const held = facts.filter(({ state }) => state !== 'dropped');
  const has: Readonly<Record<KnowledgeGap, boolean>> = {
    services: held.some(({ group }) => group === 'services') || others.some(({ kind }) => kind === 'offer'),
    reach: held.some(({ use }) => use === 'put_through'),
    prices: held.some(({ group }) => group === 'prices') || others.some(({ title }) => PRICES.test(title)),
    hours:
      held.some(({ group, title }) => group === 'contact' && HOURS.test(title)) ||
      others.some(({ title }) => HOURS.test(title)),
    never_say: held.some(({ use }) => use === 'never_say'),
  };
  return KNOWLEDGE_GAPS.filter((gap) => !has[gap]).map((id) => ({ id, ...GAP_WORDS[id] }));
}
