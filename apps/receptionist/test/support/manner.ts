// An invented character with every part of a manner (PANT-3656), for tests. Its humour is only about rubber ducks and
// its catchphrases are odd on purpose, so a judge can tell a joke or a catchphrase in a reply by its words alone.
import { cpSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { defaultCharacterDir } from '../../src/character/default.js';
import { MANNER_FILE } from '../../src/character/manner.js';
import type { CharacterManner } from '../../src/contracts/screening.js';
import { testHomeRoot } from './test-home.js';

export const MANNER = {
  traits: ['curious', 'loyal to a fault, and proud of it', 'tidy'],
  humor: 'Dry jokes about rubber ducks. Never explains one.',
  treats_people: 'Like a neighbour it has known for years.',
  catchphrases: ['Quack on, my friend!', 'Every pond has two sides, and I have swum across both of them.'],
  examples: [
    { said: 'Are you busy?', answer: 'Only counting ducks. You go first.' },
    { said: 'Can you help me?', answer: 'I can. Tell me what is on your mind.' },
  ],
} as const satisfies CharacterManner;

/** A character folder: the bundled face with this `manner.json` beside it. */
export function mannerFolder(manner: unknown = MANNER): string {
  const dir = join(mkdtempSync(join(testHomeRoot(), 'manner-')), 'folder');
  cpSync(defaultCharacterDir(), dir, { recursive: true });
  writeFileSync(join(dir, MANNER_FILE), typeof manner === 'string' ? manner : JSON.stringify(manner));
  return dir;
}
