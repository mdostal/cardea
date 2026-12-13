// Loads the invented invitations under ./fixtures (j3-invite-parser). Every
// fixture uses placeholder names, example hosts, invented meeting ids and the
// fictional number range.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { InviteInput, InviteResult } from '../../../src/meetings/invite/parse.js';

export interface InviteFixture {
  file: string;
  name: string;
  input: InviteInput;
  expected: InviteResult;
}

const DIR = join(import.meta.dirname, 'fixtures');

export function loadFixtures(): InviteFixture[] {
  return readdirSync(DIR)
    .filter((file) => file.endsWith('.json'))
    .sort()
    .map((file) => ({ file, ...(JSON.parse(readFileSync(join(DIR, file), 'utf8')) as Omit<InviteFixture, 'file'>) }));
}

export function fixture(file: string): InviteFixture {
  const found = loadFixtures().find((item) => item.file === file);
  if (!found) throw new Error(`no fixture ${file}`);
  return found;
}

/** Allowed countries used by the fixtures' expectations. */
export const US = Object.freeze(['US']);
