// The operator token (R0.5): 256 bits from the CSPRNG, kept in the install secrets.env and never
// printed or logged. Showing and rotating it are operations of their own (F3a).

import { randomBytes } from 'node:crypto';
import { closeSync, constants, existsSync, fsyncSync, readFileSync, renameSync, rmSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { Secret } from '@cardea/conversation';
import { openPrivate } from './guards.js';
import type { HomePath } from './resolve.js';

export const OPERATOR_TOKEN_KEY = 'CARDEA_OPERATOR_TOKEN';
const SECRETS_FILE = 'secrets.env';

export function secretsPath(home: HomePath): string {
  return join(home, SECRETS_FILE);
}

/**
 * Generates the operator token and stores it as `CARDEA_OPERATOR_TOKEN` in `<home>/secrets.env`: the
 * file is written with O_EXCL and mode 0600 to a temp file inside the home, then renamed into place.
 * Other entries already in secrets.env are kept. Throws, without writing, when a token already exists.
 */
export function createOperatorToken(home: HomePath): void {
  const target = secretsPath(home);
  const existing = existsSync(target) ? readFileSync(target, 'utf8') : '';
  if (parseEnv(existing).has(OPERATOR_TOKEN_KEY)) {
    throw new Error(
      `An operator token already exists in ${target}; it was left unchanged. Rotate it instead of creating a new one.`,
    );
  }

  const token = randomBytes(32).toString('base64url');
  const prefix = existing === '' || existing.endsWith('\n') ? existing : `${existing}\n`;
  const temp = join(home, `.${SECRETS_FILE}.${randomBytes(8).toString('hex')}.tmp`);
  const fd = openPrivate(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL);
  try {
    try {
      writeSync(fd, `${prefix}${OPERATOR_TOKEN_KEY}=${token}\n`);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(temp, target);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}

/** The operator token from `<home>/secrets.env`. Throws, naming the file, when there is none. */
export function readOperatorToken(home: HomePath): Secret {
  const target = secretsPath(home);
  const value = existsSync(target) ? parseEnv(readFileSync(target, 'utf8')).get(OPERATOR_TOKEN_KEY) : undefined;
  if (value === undefined || value === '') {
    throw new Error(`No operator token in ${target}. Run \`cardea init\` to create one.`);
  }
  return Secret.of(value);
}

function parseEnv(text: string): Map<string, string> {
  const entries = new Map<string, string>();
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (trimmed === '' || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq > 0) entries.set(trimmed.slice(0, eq), trimmed.slice(eq + 1));
  }
  return entries;
}
