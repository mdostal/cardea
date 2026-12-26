// An assistant as somebody is making it, not saved yet (PANT-3532): the Customize page's talk and typed test
// use it, so a voice or a manner is heard before it is kept. It is held to the same limits as a stored one, is
// only ever used for a practice conversation, and stores nothing. The role's rules, knowledge and permissions
// are the role's own, as for any assistant.
import { z } from 'zod';
import { type CharacterVoice, CharacterVoiceSchema } from '../character/format.js';
import { readLibraryCharacter } from '../character/library.js';
import type { TriedAssistant } from '../contracts/channel.js';
import type { HomePath } from '../home/resolve.js';
import { assistantNameField, characterIdField, personalitySchema } from './model.js';

/** What `talk.start` and the Talk page's voice take: the fields of `assistants.set` that are heard. */
export const triedAssistantInput = z.strictObject({
  name: assistantNameField,
  tone: personalitySchema.shape.tone,
  bio: personalitySchema.shape.bio,
  character: characterIdField.optional(),
  voice_provider: CharacterVoiceSchema.shape.provider,
  voice_model: CharacterVoiceSchema.shape.model,
  voice: CharacterVoiceSchema.shape.voice,
  voice_instructions: CharacterVoiceSchema.shape.instructions,
});

export function triedAssistantOf(input: z.infer<typeof triedAssistantInput>): TriedAssistant {
  const voice: CharacterVoice = {
    ...(input.voice_provider === undefined ? {} : { provider: input.voice_provider }),
    ...(input.voice_model === undefined ? {} : { model: input.voice_model }),
    ...(input.voice === undefined ? {} : { voice: input.voice }),
    ...(input.voice_instructions === undefined ? {} : { instructions: input.voice_instructions }),
  };
  return {
    name: input.name,
    ...(input.tone === undefined ? {} : { tone: input.tone }),
    ...(input.bio === undefined ? {} : { bio: input.bio }),
    character: input.character ?? null,
    ...(Object.keys(voice).length === 0 ? {} : { voice }),
  };
}

/** The voice it is heard with: its own, else the one of the character it wears, as for a stored assistant. */
export function triedVoice(home: HomePath, tried: TriedAssistant): CharacterVoice | undefined {
  if (tried.voice !== undefined) return tried.voice;
  return tried.character === null ? undefined : readLibraryCharacter(home, tried.character)?.manifest.voice;
}
