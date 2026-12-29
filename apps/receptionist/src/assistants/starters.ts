// Starter personas (PANT-3532): a manner somebody picks and changes instead of writing from nothing. Each is one
// YAML file in `starters/` beside this file, or in `personas/` in the instance home, in the format of
// docs/persona-format.md. A starter is words only: a name to suggest, a tone, a bio, a line to hear and how the
// voice speaks. It has no field that could change what a role may know, say or do, and once saved its words
// sit below the fixed rules like any tone an operator typed.
import { closeSync, constants, fstatSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';
import { z } from 'zod';
import { CHARACTER_CAPS } from '../character/format.js';
import { openNoFollow } from '../home/access.js';
import type { HomePath } from '../home/resolve.js';
import { stripControl } from '../screening/config.js';
import { ASSISTANT_CAPS, assistantNameField } from './model.js';

export const STARTER_CAPS = Object.freeze({
  bytes: 8 * 1024,
  /** Files read from one folder. */
  files: 60,
  title: 40,
  suits: 120,
  line: 300,
  words: 6,
  word: 24,
});

const text = (max: number) =>
  z
    .string()
    .transform(stripControl)
    .pipe(z.string().trim().min(1, 'must not be empty').max(max, `at most ${max} characters`));

export const StarterSchema = z.strictObject({
  format_version: z.literal(1),
  /** What the choice is called, for example "Warm and sweet". */
  title: text(STARTER_CAPS.title),
  /** A name to suggest; the person picks their own. */
  name: assistantNameField,
  suits: text(STARTER_CAPS.suits),
  tone: text(ASSISTANT_CAPS.tone),
  bio: text(ASSISTANT_CAPS.bio),
  /** Something this persona would say on the phone. */
  line: text(STARTER_CAPS.line),
  /** How the voice speaks, for speech providers that take directions. */
  speaking_style: text(CHARACTER_CAPS.voiceInstructions).optional(),
  /** Words a speech provider may use of a voice that fits, for example "warm"; matched against its own notes. */
  voice_words: z
    .array(
      z
        .string()
        .trim()
        .toLowerCase()
        .regex(/^[a-z][a-z-]*$/, 'one word each')
        .max(STARTER_CAPS.word),
    )
    .max(STARTER_CAPS.words)
    .default([]),
});

export type Starter = Omit<z.infer<typeof StarterSchema>, 'format_version'> & {
  /** The file name without its number and extension. */
  id: string;
};

/** The starters this build ships. */
export const starterDir = (): string => fileURLToPath(new URL('./starters', import.meta.url));
/** Where an operator puts their own. */
export const ownStarterDir = (home: HomePath): string => join(home, 'personas');

const FILE = /^(?:\d+-)?([a-z0-9][a-z0-9-]{0,47})\.yaml$/;

/** The file's text, or undefined when it is a link, no plain file, or too large. */
function readPlainFile(path: string): string | undefined {
  let fd: number;
  try {
    fd = openNoFollow(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
  } catch {
    return undefined;
  }
  try {
    const stat = fstatSync(fd);
    return stat.isFile() && stat.size <= STARTER_CAPS.bytes ? readFileSync(fd, 'utf8') : undefined;
  } finally {
    closeSync(fd);
  }
}

export interface StartersRead {
  starters: Starter[];
  /** Files that are no starter, with the first reason; the others are still offered. */
  skipped: { file: string; reason: string }[];
}

function readFolder(dir: string): StartersRead {
  const read: StartersRead = { starters: [], skipped: [] };
  let names: string[];
  try {
    names = readdirSync(dir).filter((name) => name.endsWith('.yaml'));
  } catch {
    return read;
  }
  for (const file of names.sort().slice(0, STARTER_CAPS.files)) {
    const id = FILE.exec(file)?.[1];
    const skip = (reason: string) => read.skipped.push({ file: file.slice(0, 80), reason });
    if (id === undefined) {
      skip('the file name may hold lowercase letters, digits and hyphens only');
      continue;
    }
    const raw = readPlainFile(join(dir, file));
    if (raw === undefined) {
      skip(`not a plain file of at most ${STARTER_CAPS.bytes / 1024} KB`);
      continue;
    }
    let document: unknown;
    try {
      document = parseYaml(raw, { maxAliasCount: 0 });
    } catch {
      skip('not valid YAML');
      continue;
    }
    const parsed = StarterSchema.safeParse(document);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      skip(`${issue?.path.join('.') || 'file'}: ${issue?.message ?? 'not a starter'}`);
      continue;
    }
    const { format_version: _version, ...starter } = parsed.data;
    read.starters.push({ id, ...starter });
  }
  return read;
}

/** The operator's own starters first, then the ones this build ships that they did not replace by id. */
export function readStarters(home: HomePath): StartersRead {
  const own = readFolder(ownStarterDir(home));
  const shipped = readFolder(starterDir());
  const taken = new Set(own.starters.map((starter) => starter.id));
  return {
    starters: [...own.starters, ...shipped.starters.filter((starter) => !taken.has(starter.id))],
    skipped: [...own.skipped, ...shipped.skipped],
  };
}
