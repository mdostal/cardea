// Which character a character operation is about (PANT-3378, s20-character-library): a library id, or, for one
// release, the slug of a receptionist, which names the character its derived assistant wears (plan decision 5).
//
// The slug stays the operation's `slugArg`, so a token limited to some receptionists may still use the slug
// form for its own; the id form names no receptionist and needs a token for all of them.
import { characterIdField } from '../../assistants/model.js';
import { readAssistantsIfAny } from '../../assistants/store.js';
import {
  type InstalledCharacter,
  isCharacterId,
  readLibraryCharacter,
  receptionistsWearing,
} from '../../character/library.js';
import { readInstalledCharacter } from '../../character/store.js';
import type { HomePath } from '../../home/resolve.js';
import { OperationError } from '../registry.js';
import { slugField } from './fields.js';

/** The two ways to name a character; exactly one is given. */
export const characterRefFields = {
  id: characterIdField.optional(),
  /** Alias for one release: the character the receptionist's own (derived) assistant wears. */
  slug: slugField.optional(),
};

export interface CharacterRef {
  /** The library id, or null for a receptionist with none in the library. */
  id: string | null;
  /** The receptionist named by the slug form; null for the id form. */
  receptionist: string | null;
  character: InstalledCharacter | null;
}

/** Resolves `{ id }` or `{ slug }` to the character it names. */
export function characterRef(
  home: HomePath,
  input: { id?: string | undefined; slug?: string | undefined },
  onImage?: (id: string, bytes: Buffer) => void,
): CharacterRef {
  if ((input.id === undefined) === (input.slug === undefined)) {
    throw new OperationError('Name one character: its id, or --slug <receptionist> for the one it wears.');
  }
  if (input.id !== undefined) {
    return { id: input.id, receptionist: null, character: readLibraryCharacter(home, input.id, onImage) };
  }
  const slug = input.slug as string;
  const character = readInstalledCharacter(home, slug, onImage);
  return { id: character?.id ?? null, receptionist: slug, character };
}

/**
 * Who wears library character `id`: stored assistants that name it, and receptionists whose own (derived)
 * assistant wears it, by slug, sorted.
 */
export async function wearersOf(home: HomePath, id: string): Promise<string[]> {
  const { assistants } = await readAssistantsIfAny(home);
  const names = new Set(receptionistsWearing(home, id));
  for (const assistant of assistants) if (assistant.character === id) names.add(assistant.slug);
  return [...names].sort();
}

/** The input field a typed character name goes to: `id` for a library id, else `slug` (the CLI's positional). */
export function characterRefField(value: string): 'id' | 'slug' {
  return isCharacterId(value) ? 'id' : 'slug';
}
