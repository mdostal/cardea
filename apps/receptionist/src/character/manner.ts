// How a character is, part by part (PANT-3656): its traits, humour, how it treats people, catchphrases and
// examples. They live in `manner.json` beside `character.yaml`, never inside it: an older release reads the whole
// package as no character when `character.yaml` holds a field it does not know, and never looks at this file.
//
// All of it is operator text: one line per part, capped, and shown to the model only inside the operator block
// (screening/character-part.ts), below the fixed rules.
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import type { CharacterManner } from '../contracts/screening.js';
import { stripControl } from '../screening/config.js';
import { withoutHidden } from '../text/hidden.js';

export const MANNER_FILE = 'manner.json';

/** What a character may keep; how much of it a conversation is given is capped apart (`CHARACTER_PART_MAX`). */
export const MANNER_CAPS = Object.freeze({
  traits: 16,
  /** One trait or catchphrase. */
  item: 300,
  /** Humour, how it treats people, and each side of an example. */
  text: 3000,
  catchphrases: 20,
  examples: 10,
});

/** Maximum size of `manner.json` in bytes (512 KiB): above every part at its cap. */
export const MANNER_MAX_BYTES = 512 * 1024;

/** One line of plain text: line breaks become spaces, control and text-direction characters go. */
export function mannerLine(value: string): string {
  return stripControl(withoutHidden(value.replace(/\s+/g, ' '), 'direction').replace(/ {2,}/g, ' '));
}

const line = (max: number) =>
  z
    .string()
    .transform(mannerLine)
    .pipe(z.string().min(1, 'must not be empty').max(max, `at most ${max} characters`));
const lines = (count: number, what: string) =>
  z.array(line(MANNER_CAPS.item)).max(count, `at most ${count} ${what}`).optional();

/** Not strict: a part a later release adds is left out here, and the rest is still used. */
export const CharacterMannerSchema = z.object({
  traits: lines(MANNER_CAPS.traits, 'traits'),
  humor: line(MANNER_CAPS.text).optional(),
  treats_people: line(MANNER_CAPS.text).optional(),
  catchphrases: lines(MANNER_CAPS.catchphrases, 'catchphrases'),
  examples: z
    .array(z.object({ said: line(MANNER_CAPS.text), answer: line(MANNER_CAPS.text) }))
    .max(MANNER_CAPS.examples, `at most ${MANNER_CAPS.examples} examples`)
    .optional(),
});

/** The manner without its empty parts, or undefined when nothing is left. */
export function mannerOf(parts: CharacterManner): CharacterManner | undefined {
  const kept = Object.entries(parts).filter(([, value]) => value !== undefined && value.length > 0);
  return kept.length === 0 ? undefined : (Object.fromEntries(kept) as CharacterManner);
}

/** Checks the text of a `manner.json`. */
export function parseManner(
  text: string,
): { ok: true; manner?: CharacterManner } | { ok: false; errors: { file: string; message: string }[] } {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, errors: [{ file: MANNER_FILE, message: 'not valid JSON' }] };
  }
  const parsed = CharacterMannerSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false,
      errors: parsed.error.issues.map((issue) => ({
        file: issue.path.length > 0 ? `${MANNER_FILE}:${issue.path.join('.')}` : MANNER_FILE,
        message: issue.message,
      })),
    };
  }
  const manner = mannerOf(parsed.data);
  return { ok: true, ...(manner === undefined ? {} : { manner }) };
}

/** Reads `manner.json` of a character folder; a folder without one has no manner. A link is refused. */
export function readManner(root: string): ReturnType<typeof parseManner> {
  const path = join(root, MANNER_FILE);
  if (!existsSync(path)) return { ok: true };
  const stat = lstatSync(path);
  if (!stat.isFile()) return { ok: false, errors: [{ file: MANNER_FILE, message: 'path is not a regular file' }] };
  if (stat.size > MANNER_MAX_BYTES) {
    return {
      ok: false,
      errors: [{ file: MANNER_FILE, message: `exceeds maximum size of ${MANNER_MAX_BYTES} bytes` }],
    };
  }
  return parseManner(readFileSync(path, 'utf8'));
}
