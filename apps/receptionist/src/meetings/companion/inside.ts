// The assistant that sits in (s18-sit-in, D108): the install's internal role, the one whose audience is `inside`,
// and the assistant it answers as by default. It answers the team only and has no call tools (D104); sitting in,
// it says nothing but its own three lines (sit-in.ts). An install with no inside role has nobody to sit in.
import { readAssistantsIfAny } from '../../assistants/store.js';
import type { HomePath } from '../../home/resolve.js';

export interface InsideAssistant {
  /** The inside role's slug. */
  role: string;
  /** The assistant's slug. */
  assistant: string;
  /** The name it speaks by. */
  name: string;
}

/** The first inside role by slug and its default assistant; undefined when the install has none. */
export async function insideAssistant(home: HomePath): Promise<InsideAssistant | undefined> {
  const { assistants, pairings } = await readAssistantsIfAny(home);
  const role = pairings.find((pairing) => pairing.audience === 'inside');
  if (role === undefined) return undefined;
  const assistant = assistants.find((a) => a.slug === role.defaultAssistant);
  if (assistant === undefined) return undefined;
  return { role: role.role, assistant: assistant.slug, name: assistant.name };
}
