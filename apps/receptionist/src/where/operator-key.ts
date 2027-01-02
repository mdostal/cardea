// The operator's SSH public key, as the operator hands it to Cardea (D265). Cardea does not look for a key on
// the machine: where a hosting provider needs one to let the operator sign in to a new server, the operator
// pastes the public key line or names the file that holds it (`cardea host rent --public-key-file <file>`).
//
// What is taken: the public half of a key pair only. The private half is never asked for, opened, copied or
// sent by Cardea; signing in is done by the operator's own `ssh` program. Before the text goes anywhere it must
// be one Ed25519 public key line and nothing else, so anything other than a public key is refused, not sent.
//
// Where it goes: to the hosting provider the operator chose, when they rent a server (adapters/host). For a
// server they already have, `ssh-copy-id` installs a key and chooses it itself (where/bootstrap.ts).

/** One Ed25519 public key line: the type, the key in base64, and an optional comment on the same line. */
const PUBLIC_KEY_LINE = /^ssh-ed25519 [A-Za-z0-9+/=]+( [^\n]*)?$/;

export const NO_PUBLIC_KEY = 'No Ed25519 public key to install.';
/** What the operator is told when a rental needs the key and none was given. */
export const GIVE_PUBLIC_KEY =
  'Give your SSH public key, so that you can sign in to the new server: --public-key-file <file> names the file (ssh-keygen -t ed25519 makes a key pair and says where it saved the public key, a file ending in .pub), or --public-key "<line>" takes the line itself.';

/** Whether `text` is one Ed25519 public key line and nothing else. */
export const isPublicKeyLine = (text: string): boolean => PUBLIC_KEY_LINE.test(text);

/**
 * The public key the operator gave, trimmed. Throws (with `refuse`, so a caller keeps its own error type) when
 * none was given or the text is not one Ed25519 public key line.
 */
export function operatorPublicKey(
  given: string | undefined,
  refuse: (message: string, tell?: string) => Error = (message) => new Error(message),
): string {
  const key = (given ?? '').trim();
  if (key === '') throw refuse(NO_PUBLIC_KEY, GIVE_PUBLIC_KEY);
  if (!isPublicKeyLine(key)) throw refuse(NO_PUBLIC_KEY, `That is not one Ed25519 public key line. ${GIVE_PUBLIC_KEY}`);
  return key;
}
