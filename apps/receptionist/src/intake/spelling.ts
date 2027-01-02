// Names a setup interview heard wrong. Speech recognition writes a name as it sounds, so one correction, spoken or
// typed, puts the same name right everywhere in the notes. Only whole words change, and only to a word that sounds
// like them. Pure functions; the words are data.
import { type Answer, active, type Checklist } from './checklist.js';
import { linesOf } from './readback.js';

const RESPELLED_MAX = 40;
const WORD = /[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu;
const wordsOf = (text: string): string[] => text.match(WORD) ?? [];

/** How many letters differ. */
export function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    const next = [i];
    for (let j = 1; j <= b.length; j += 1) {
      next[j] = Math.min(
        (row[j] as number) + 1,
        (next[j - 1] as number) + 1,
        (row[j - 1] as number) + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    row = next;
  }
  return row[b.length] as number;
}

/** The same name in another spelling: "Hartwel" and "Hartwell", never "Mark" and "Marko". */
const respelling = (from: string, to: string): boolean => {
  const [a, b] = [from.toLowerCase(), to.toLowerCase()];
  if (a === b || Math.min(a.length, b.length) < 4 || a.startsWith(b) || b.startsWith(a)) return false;
  return /^\p{Lu}/u.test(to) && distance(a, b) <= Math.max(1, Math.floor(Math.max(a.length, b.length) / 3));
};

/** Notes which words of `before` were respelled in `after`; words added or taken out say nothing about spelling. */
export function learnSpelling(list: Checklist, before: string, after: string): void {
  const [old, now] = [wordsOf(before), wordsOf(after)];
  if (old.length !== now.length) return;
  const changed = old.flatMap((from, at) => (from === now[at] ? [] : [[from, now[at] as string] as const]));
  // One or two words of a name; more is another answer.
  if (changed.length === 0 || changed.length > 2 || !changed.every(([from, to]) => respelling(from, to))) return;
  for (const [from, to] of changed) {
    delete list.respelled[to.toLowerCase()];
    for (const [heard, spelled] of Object.entries(list.respelled)) {
      if (spelled.toLowerCase() === from.toLowerCase()) list.respelled[heard] = to;
    }
    if (Object.keys(list.respelled).length < RESPELLED_MAX) list.respelled[from.toLowerCase()] = to;
  }
}

/** `text` with every name spelled as it was corrected. */
export const spelled = (list: Checklist, text: string): string =>
  text.replace(WORD, (word) => {
    const right = Object.hasOwn(list.respelled, word.toLowerCase()) ? list.respelled[word.toLowerCase()] : undefined;
    return right ?? word;
  });

/** Puts the corrected names into every note. What was agreed to stays agreed: only its spelling changed. */
export function respell(list: Checklist): void {
  if (Object.keys(list.respelled).length === 0) return;
  const before = linesOf(list);
  const fix = (items: Partial<Record<string, Answer>>) => {
    for (const answer of Object.values(items)) if (answer !== undefined) answer.value = spelled(list, answer.value);
  };
  fix(list.company);
  for (const one of active(list)) {
    one.label = spelled(list, one.label);
    fix(one.items);
  }
  const after = new Map(linesOf(list).map(({ id, text }) => [id, text]));
  for (const { id, text } of before) {
    const now = after.get(id);
    if (now === undefined || now === text) continue;
    if (list.agreed[id] === text) list.agreed[id] = now;
    if (list.skipped[id] === text) list.skipped[id] = now;
  }
}
