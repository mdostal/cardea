// What this install holds that the wizard's first section reads (PANT-3336, PANT-3395): the stored assistants
// and pairings, and the receptionists with a character installed, whose look and voice an assistant may take.

import { readAssistantsIfAny } from '../assistants/store.js';
import { receptionistCharacterId } from '../character/library.js';
import type { HomePath } from '../home/resolve.js';
import type { RolesOnFile } from './steps/roles.js';

/** Reads them; nothing is stored in a home with no registry yet, and none is created to read it. */
export async function readRolesOnFile(home: HomePath): Promise<RolesOnFile> {
  const { assistants, pairings } = await readAssistantsIfAny(home);
  const names = new Map(assistants.map((assistant) => [assistant.slug, assistant.name]));
  const characters = pairings.flatMap(({ role }) => {
    const id = receptionistCharacterId(home, role);
    return id === null ? [] : [{ slug: role, id, name: names.get(role) ?? role }];
  });
  return { assistants, pairings, ...(characters.length === 0 ? {} : { characters }) };
}
