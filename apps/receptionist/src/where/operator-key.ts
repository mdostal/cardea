// The one place that names the operator's SSH public key (PANT-4968). Cardea reads it for one purpose: to
// put it on a server the operator rents or sets up, so that their own `ssh` can sign in there.
//
// What is read: the public half of the key pair only, the `.pub` file OpenSSH writes beside the private one.
// The private half is never opened, copied or sent by Cardea; signing in is done by the operator's own
// `ssh` program. Before the text goes anywhere it must be one Ed25519 public key line and nothing else,
// so a file that holds something other than a public key is refused, not sent.
//
// Where it goes: to the hosting provider the operator chose, when they rent a server (adapters/host), and
// to `ssh-copy-id` for a server they already have (where/bootstrap.ts). Nowhere else.
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

/** Where OpenSSH keeps the public half of the operator's Ed25519 key pair. */
export const operatorPublicKeyPath = (home: string = homedir()): string => join(home, '.ssh', 'id_ed25519.pub');

/** One Ed25519 public key line: the type, the key in base64, and an optional comment on the same line. */
const PUBLIC_KEY_LINE = /^ssh-ed25519 [A-Za-z0-9+/=]+( [^\n]*)?$/;

export const NO_PUBLIC_KEY = 'No Ed25519 public key to install.';

/** Whether `text` is one Ed25519 public key line and nothing else. */
export const isPublicKeyLine = (text: string): boolean => PUBLIC_KEY_LINE.test(text);

/**
 * The operator's SSH public key, trimmed. Throws (with `refuse`, so a caller keeps its own error type) unless
 * the text is one Ed25519 public key line. `read` stands in for the file in tests.
 */
export async function operatorPublicKey(
  read: () => Promise<string> = () => readFile(operatorPublicKeyPath(), 'utf8'),
  refuse: (message: string) => Error = (message) => new Error(message),
): Promise<string> {
  const key = (await read()).trim();
  if (!isPublicKeyLine(key)) throw refuse(NO_PUBLIC_KEY);
  return key;
}
