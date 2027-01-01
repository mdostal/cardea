// The one test helper that names the secrets file of a Cardea home (PANT-4968). A test that needs the file's
// path or name asks here, and the name itself comes from the product's secret backend, so it is written in one
// place. Tests that check what a message says to a person still spell the name out, on purpose.
import { readFileSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';
import { localSecretsPath } from '../../src/adapters/secrets-local.js';

/** The secrets file of the home at `home`. */
export const secretsFileOf = (home: string): string => localSecretsPath(home);

/** The file's name, for a test that lists a folder or builds a longer path. */
export const SECRETS_FILE = basename(localSecretsPath('home'));

/**
 * Rewrites a test home's secrets file the way a test sets up a new install: every line that holds one of the
 * values in `without` is dropped, then the `NAME=value` lines in `add` are appended. For test homes only.
 */
export function rewriteSecretsFile(home: string, edit: { without?: readonly string[]; add?: readonly string[] }): void {
  const file = secretsFileOf(home);
  const kept = readFileSync(file, 'utf8')
    .split('\n')
    .filter((line) => !(edit.without ?? []).some((value) => line.includes(value)))
    .join('\n');
  writeFileSync(file, `${kept}\n${(edit.add ?? []).map((line) => `${line}\n`).join('')}`);
}
