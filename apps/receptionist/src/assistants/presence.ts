// What an assistant carries to every role it holds (PANT-3338, D108): the voice callers hear, the name a
// meeting hears and shows, and its look (the installed character it wears). The role still decides knowledge,
// permissions and rules; nothing here reads or changes them.
//
// A role with no stored pairing answers as it always has: its own name, its own character and its voice. Every
// place that picks a voice, a meeting name or a camera asks `pairedPresence` first and keeps that old path when
// it answers undefined.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { CharacterVoice } from '../character/format.js';
import { type InstalledCharacter, readLibraryCharacter } from '../character/library.js';
import { ttsAdapterIdForProvider } from '../character/voice.js';
import type { HomePath } from '../home/resolve.js';
import { INSTANCE_DB } from '../store/system-store.js';
import type { Assistant } from './model.js';
import { assistantForCall, readRole } from './store.js';

export interface AssistantPresence {
  /** The assistant's slug. */
  assistant: string;
  /** The name it speaks by, in a meeting as on the phone. */
  name: string;
  /** The name a meeting shows, as written; undefined shows `name` followed by "(AI assistant)". */
  meetingName: string | undefined;
  /** The id of the library character it wears: its look on a meeting camera. Null wears none. */
  characterId: string | null;
  character: InstalledCharacter | null;
  /**
   * Its own voice, else the worn character's; undefined leaves the role's speech settings as they are. A voice of
   * its own that says nothing on how to speak keeps the character's way of speaking (PANT-3707).
   */
  voice: CharacterVoice | undefined;
}

/**
 * Choosing a voice by name must not drop how the character speaks: its instructions stay unless the assistant has
 * its own, and only with the same speech provider, since another one may not take them.
 */
function voiceWorn(own: CharacterVoice | undefined, worn: CharacterVoice | undefined): CharacterVoice | undefined {
  if (own === undefined) return worn;
  if (own.instructions !== undefined || worn?.instructions === undefined) return own;
  const same = ttsAdapterIdForProvider(own.provider) === ttsAdapterIdForProvider(worn.provider);
  return same ? { ...own, instructions: worn.instructions } : own;
}

/** The presence of one assistant, with `readCharacter` reading the library character it wears. */
export function presenceOf(
  assistant: Pick<Assistant, 'slug' | 'name' | 'character' | 'voice' | 'meetingName'>,
  readCharacter: (id: string) => InstalledCharacter | null,
): AssistantPresence {
  const character = assistant.character === null ? null : readCharacter(assistant.character);
  return {
    assistant: assistant.slug,
    name: assistant.name,
    meetingName: assistant.meetingName,
    characterId: assistant.character,
    character,
    voice: voiceWorn(assistant.voice, character?.manifest.voice),
  };
}

/**
 * The presence of the assistant that answers for `role`, or undefined when the role answers as its own
 * receptionist (no pairing stored, or its own derived assistant). `requested` is what brought the call, as in
 * `assistantForCall`; absent, the role's default assistant.
 */
export async function pairedPresence(
  home: HomePath,
  role: string,
  requested?: string,
): Promise<AssistantPresence | undefined> {
  // An install with no registry yet has no pairings; do not create one just to ask.
  if (!existsSync(join(home, INSTANCE_DB))) return undefined;
  const paired = await assistantForCall(home, role, requested);
  if (paired === undefined) return undefined;
  return presenceOf(paired.assistant, (id) => readLibraryCharacter(home, id));
}

/**
 * The presence of one named assistant when it answers for `role` (PANT-3386): the assistant a mixed role
 * picked for a call. Undefined when the role does not allow it, or it is the role's own derived assistant.
 */
export async function assistantPresence(
  home: HomePath,
  role: string,
  assistant: string,
): Promise<AssistantPresence | undefined> {
  if (!existsSync(join(home, INSTANCE_DB))) return undefined;
  const found = (await readRole(home, role))?.assistants.find((a) => a.slug === assistant);
  if (found === undefined || (found.derived && found.slug === role)) return undefined;
  return presenceOf(found, (id) => readLibraryCharacter(home, id));
}

/** The names a role goes by in a meeting: the one it speaks by, and the one shown when it is not the default. */
export interface MeetingNames {
  receptionistName: string;
  displayName: string | undefined;
}

/**
 * The meeting names of a role: a paired assistant's name and meeting name on every role it holds, else the
 * role's own (`own`, read only when the role is not paired). The role's own display name never shows for an
 * assistant: two roles sharing one assistant show the same name.
 */
export function meetingNamesOf(paired: AssistantPresence | undefined, own: () => MeetingNames): MeetingNames {
  if (paired === undefined) return own();
  return { receptionistName: paired.name, displayName: paired.meetingName };
}
