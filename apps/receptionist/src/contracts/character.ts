// The `character` capability contract (s9-character-format, D65).
// Every character adapter imports into the same folder format (`character.yaml` + validated images).
import type { CharacterValidationResult } from '../character/format.js';

export const CHARACTER_CAPABILITY = 'character' as const;

/** Recorded provenance of an installed character (never holds secrets). */
export interface CharacterSourceMeta {
  /** Adapter id that imported the character, e.g. `character.local` or `default`. */
  adapter: string;
  /** Human-readable source label (e.g. `default`, folder path, or maker id). */
  source: string;
  /** ISO-8601 timestamp when the character was copied into the receptionist's directory. */
  imported_at: string;
  /** The maker's credit line, kept with a character taken from a catalogue (PANT-3535). */
  credit?: string;
  /** The licence it was taken under, as the catalogue listed it (PANT-3535). */
  licence?: { name: string; url: string };
}

/** A character adapter produces a validated local folder ready to be copied into a receptionist's directory. */
export interface CharacterAdapter {
  /** Resolves or fetches a character into a local folder and validates it against the Cardea format. */
  prepareFolder(input: Readonly<Record<string, unknown>>): Promise<{
    folder: string;
    source: string;
    validation: CharacterValidationResult;
    warning?: string;
    cleanup?: () => Promise<void> | void;
  }>;
}
