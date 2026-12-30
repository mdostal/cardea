// The names of this side of the call, as speech recognition may write them. A caller who says "is this Cardea?" and is
// written down as "Cartia" has not named a company of theirs (first real call, 30 December).
import { distance } from '../intake/spelling.js';

const PRODUCT = 'Cardea';
/** Shorter names are too near to other words to be compared by letters. */
const COMPARED_FROM = 6;

const plain = (name: string): string => name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

/** Its consonants with the soft ones made hard: "Cardea" and "Cartia" are the same, "Carter" is not. */
const HARD: Record<string, string> = { b: 'p', d: 't', g: 'k', v: 'f', z: 's', c: 'k', q: 'k' };
const consonants = (word: string): string =>
  word.replace(/[aeiouyhw]/g, '').replace(/[bdgvzcq]/g, (letter) => HARD[letter] as string);

/** The product's name and the receptionist's own, without empty ones. */
export const ownNames = (assistantName: string | undefined): string[] => [
  PRODUCT,
  ...(assistantName?.trim() ? [assistantName.trim()] : []),
];

/** Whether a company a caller is said to be from is one of `names`, exactly or as it sounds. */
export function isOwnName(company: string, names: readonly string[]): boolean {
  const heard = plain(company);
  return names.some((name) => {
    const own = plain(name);
    if (own === '') return false;
    return (
      heard === own ||
      (Math.min(own.length, heard.length) >= COMPARED_FROM &&
        distance(heard, own) <= 2 &&
        consonants(heard) === consonants(own))
    );
  });
}
