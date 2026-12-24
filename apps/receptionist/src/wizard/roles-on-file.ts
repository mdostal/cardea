// What this install holds that the wizard's first section reads (PANT-3336, PANT-3395): the stored assistants
// and pairings, and the receptionists with a character installed, whose look and voice an assistant may take.

import { existsSync } from 'node:fs';
import { readAssistantsIfAny } from '../assistants/store.js';
import { characterDirOf } from '../character/store.js';
import type { HomePath } from '../home/resolve.js';
import type { RolesOnFile } from './steps/roles.js';

/** Reads them; nothing is stored in a home with no registry yet, and none is created to read it. */
export async function readRolesOnFile(home: HomePath): Promise<RolesOnFile> {
  const { assistants, pairings } = await readAssistantsIfAny(home);
  const names = new Map(assistants.map((assistant) => [assistant.slug, assistant.name]));
  const characters = pairings
    .filter((pairing) => existsSync(characterDirOf(home, pairing.role)))
    .map((pairing) => ({ slug: pairing.role, name: names.get(pairing.role) ?? pairing.role }));
  return { assistants, pairings, ...(characters.length === 0 ? {} : { characters }) };
}
