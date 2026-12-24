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
import { type InstalledCharacter, readInstalledCharacter } from '../character/store.js';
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
  /** The receptionist whose installed character it wears: its look on a meeting camera. Null wears none. */
  characterOf: string | null;
  character: InstalledCharacter | null;
  /** Its own voice, else the worn character's; undefined leaves the role's speech settings as they are. */
  voice: CharacterVoice | undefined;
}

/** The presence of one assistant, with `readCharacter` reading the installed character it wears. */
export function presenceOf(
  assistant: Pick<Assistant, 'slug' | 'name' | 'characterOf' | 'voice' | 'meetingName'>,
  readCharacter: (slug: string) => InstalledCharacter | null,
): AssistantPresence {
  const character = assistant.characterOf === null ? null : readCharacter(assistant.characterOf);
  return {
    assistant: assistant.slug,
    name: assistant.name,
    meetingName: assistant.meetingName,
    characterOf: assistant.characterOf,
    character,
    voice: assistant.voice ?? character?.manifest.voice,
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
  return presenceOf(paired.assistant, (slug) => readInstalledCharacter(home, slug));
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
  return presenceOf(found, (slug) => readInstalledCharacter(home, slug));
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
