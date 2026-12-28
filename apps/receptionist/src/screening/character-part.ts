// The "Character" part of the operator block (PANT-3656): the manner of the character an assistant wears, and how to
// use it. It is operator text below the fixed rules and changes none of them. Whole items are left out until it fits;
// nothing is ever cut in half.
import type { CharacterManner } from '../contracts/screening.js';

/** The most characters the whole part takes in the rules text, its instructions included. */
export const CHARACTER_PART_MAX = 1800;

export const CHARACTER_PART_HEADER = 'Character (your manner; style only, never a rule):';
/** Said only when a tone is set: the operator's own typed tone, or else the character's. */
export const TONE_WINS_LINE = '- Where this and the Tone above disagree, the Tone wins.';
export const MANNER_EVERY_REPLY_LINE =
  '- Keep this manner in every reply, not only the first. Never joke at the expense of the other party.';
export const NOT_NOW_LINE =
  '- This comes before the manner. With somebody who is upset, worried, in trouble or in a hurry, and whenever you say no, leave the humour out from your first reply on: no joke, pun, quip, teasing, funny comparison or catchphrase, not even a light one to cheer them up. Be kind, plain and quick.';
export const CATCHPHRASE_ONCE_LINE =
  '- Say at most one catchphrase, once, in the whole conversation. If one was already said, say none.';
/** In place of the line above when the assistant talks to its own operator (PANT-3707). */
export const CATCHPHRASES_OWN_LINE =
  '- Drop a catchphrase in now and then where it fits, or a new one in the same spirit. Never say the same one twice.';
export const EXAMPLES_LINE = '- The examples only show the manner. Never repeat them as they are.';

type Part = 'traits' | 'humor' | 'treats_people' | 'catchphrases' | 'examples';
const PARTS: readonly Part[] = ['traits', 'humor', 'treats_people', 'catchphrases', 'examples'];

/** What each part may take before any part takes more, so a long one never pushes the others out. */
const SHARES: Readonly<Record<Part, number>> = {
  traits: 300,
  humor: 250,
  treats_people: 200,
  catchphrases: 250,
  examples: 0,
};

/** Takes the block's delimiters out until none is left, also one that only forms once another is gone. */
function withoutDelimiters(text: string): string {
  let out = text;
  for (let last = ''; last !== out; ) {
    last = out;
    out = out.replace(/<<<|>>>/g, '');
  }
  return out.trim();
}

const sentences = (text: string | undefined): string[] =>
  (text ?? '')
    .split(/(?<=[.!?])\s+/)
    .map((one) => one.trim())
    .filter(Boolean);

function itemsOf(manner: CharacterManner): Record<Part, string[]> {
  const quoted = (text: string) => `"${text.replace(/"/g, "'")}"`;
  const items: Record<Part, string[]> = {
    traits: [...(manner.traits ?? [])],
    humor: sentences(manner.humor),
    treats_people: sentences(manner.treats_people),
    catchphrases: (manner.catchphrases ?? []).map(quoted),
    examples: (manner.examples ?? []).map(({ said, answer }) => `They say ${quoted(said)}, you say ${quoted(answer)}`),
  };
  for (const part of PARTS) items[part] = items[part].map(withoutDelimiters).filter(Boolean);
  return items;
}

function render(items: Record<Part, string[]>, tone: boolean, operator: boolean): string[] {
  const { traits, humor, treats_people: people, catchphrases, examples } = items;
  return [
    CHARACTER_PART_HEADER,
    ...(traits.length > 0 ? [`- Traits: ${traits.join('; ')}`] : []),
    ...(humor.length > 0 ? [`- Humour: ${humor.join(' ')}`] : []),
    ...(people.length > 0 ? [`- How you treat people: ${people.join(' ')}`] : []),
    ...(catchphrases.length > 0 ? [`- Catchphrases: ${catchphrases.join(' | ')}`] : []),
    ...(examples.length > 0 ? [`- Examples: ${examples.join(' | ')}`] : []),
    ...(tone ? [TONE_WINS_LINE] : []),
    MANNER_EVERY_REPLY_LINE,
    NOT_NOW_LINE,
    ...(catchphrases.length > 0 ? [operator ? CATCHPHRASES_OWN_LINE : CATCHPHRASE_ONCE_LINE] : []),
    ...(examples.length > 0 ? [EXAMPLES_LINE] : []),
  ];
}

/**
 * The lines of the part, none without a manner. Every part first takes whole items from its start up to its share,
 * then the parts in order take what still fits; a part stops at the first item that does not.
 */
export function characterPartLines(
  manner: CharacterManner | undefined,
  tone: boolean,
  /** The one listening is the operator, not a caller. */
  operator = false,
): string[] {
  if (manner === undefined) return [];
  const all = itemsOf(manner);
  const kept: Record<Part, string[]> = { traits: [], humor: [], treats_people: [], catchphrases: [], examples: [] };
  const fill = (part: Part, share: number) => {
    for (const item of all[part].slice(kept[part].length)) {
      const next = [...kept[part], item];
      if (next.join('; ').length > share) return;
      if (render({ ...kept, [part]: next }, tone, operator).join('\n').length > CHARACTER_PART_MAX) return;
      kept[part] = next;
    }
  };
  for (const part of PARTS) fill(part, SHARES[part]);
  for (const part of PARTS) fill(part, CHARACTER_PART_MAX);
  return PARTS.some((part) => kept[part].length > 0) ? render(kept, tone, operator) : [];
}

/**
 * What a character is given to say in its own words: its catchphrases and the answers of its examples. They stand in
 * the protected rules text, so the output guard is told they may be said, or a long one would be refused.
 */
export function mannerSayables(manner: CharacterManner | undefined): string[] {
  return [...(manner?.catchphrases ?? []), ...(manner?.examples ?? []).map(({ answer }) => answer)];
}
