// A note typed over by hand while the interview goes on. The talk holds the notes in memory and writes them after
// every turn, so what was typed is kept beside them, numbered, and put into whatever the talk writes next: nobody
// has to stop talking to correct a word, and the talk never writes the old word back.
import { active, answerAt, type Checklist, COMPANY, type Gap, heldAs, isOwnItem, keyOf } from './checklist.js';
import { linesOf } from './readback.js';
import { learnSpelling, respell } from './spelling.js';

export interface TypedNote {
  /** Counts up from 1 in one interview. */
  n: number;
  item: Gap['item'];
  about: string;
  value: string;
}

/** Whether the notes have a place for it: a receptionist in them, or the company. */
export const hasPlace = (list: Checklist, { item, about }: Gap): boolean =>
  about === COMPANY
    ? !isOwnItem(item) || answerAt(list, { item, about }) !== undefined
    : isOwnItem(item) && active(list).some(({ id }) => id === about);

/** Puts every typed note the checklist has not seen into it, in order. */
export function takeTyped(list: Checklist, typed: readonly TypedNote[]): void {
  for (const one of typed) {
    if (one.n <= list.typedSeen) continue;
    list.typedSeen = one.n;
    if (!hasPlace(list, one)) continue;
    const value = heldAs(one.item, one.value);
    if (value === '') continue;
    const items: Checklist['company'] =
      one.about === COMPANY
        ? list.company
        : (active(list).find(({ id }) => id === one.about) as { items: Checklist['company'] }).items;
    const before = items[one.item as keyof typeof items];
    if (before !== undefined) learnSpelling(list, before.value, value);
    items[one.item as keyof typeof items] = {
      state: 'known',
      value,
      ...(before?.choice === undefined ? {} : { choice: before.choice }),
      quote: value,
    };
    respell(list);
    // They wrote it themselves: it is not read back to them, nor asked about.
    const key = keyOf(one);
    for (const { id, text, gaps } of linesOf(list)) if (gaps.some((gap) => keyOf(gap) === key)) list.agreed[id] = text;
  }
}
