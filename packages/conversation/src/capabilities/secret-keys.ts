// The secret key grammar and its injective environment encoding (R0.14, B4.11).
//
// A key is `<scope>/<adapter-id>/<NAME>`. The scope is a receptionist slug
// (`[a-z0-9-]{1,32}`, no leading hyphen) or the reserved `_install`; slugs hold
// no underscore, so `_install` cannot collide with one. The adapter id matches
// `[a-z]+(_[a-z]+)*\.[a-z0-9_-]+` (a capability id such as `voice_runtime` holds
// `_`, B4.26) and NAME matches `[A-Z][A-Z0-9]*(_[A-Z0-9]+)*`.
//
// The environment variable and `secrets.env` line name is
// `CARDEA_SECRET__<scope>__<adapter>__<NAME>`. Inside the scope and adapter
// components `-` is written `_H`, `.` is written `_P`, `_` is written `_U`,
// `_install` is written `_X` and every other character is upper-cased. `_` appears there only as the
// start of one of these escapes, and NAME never holds `__`, so the `__`
// separators are unambiguous and the encoding is injective; decoding re-encodes
// and compares, so only the one canonical name decodes.

/** The reserved scope of install-level default secrets. */
export const INSTALL_SCOPE = '_install';

/** The reserved name of the operator token. No adapter may declare, read, set or delete it. */
export const RESERVED_OPERATOR_TOKEN_NAME = 'OPERATOR_TOKEN';

/** Prefix of every encoded secret name. */
export const SECRET_ENV_PREFIX = 'CARDEA_SECRET__';

const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{0,31}$/;
const ADAPTER_ID_PATTERN = /^[a-z]+(?:_[a-z]+)*\.[a-z0-9_-]+$/;

/** The adapter id grammar as shown in error messages. */
export const ADAPTER_ID_GRAMMAR = '[a-z]+(_[a-z]+)*.[a-z0-9_-]+';
const NAME_PATTERN = /^[A-Z][A-Z0-9]*(_[A-Z0-9]+)*$/;
// A newline, carriage return, NUL, `=` or `/` would split a `secrets.env` line or a key.
const FORBIDDEN = /[\n\r\0=/]/;
// A value is one line of any other characters: provider keys hold `=`, `/` and `+`. Only a line break
// or a NUL cannot be kept in an environment variable or on one `secrets.env` line.
const FORBIDDEN_IN_VALUE = /[\n\r\0]/;

/** One parsed secret key. Only `parseSecretKey`, `secretKey` and `decodeSecretKey` produce one. */
export interface SecretKey {
  readonly scope: string;
  readonly adapterId: string;
  readonly name: string;
}

/** True for a receptionist slug or the install scope. */
export function isSecretScope(scope: string): boolean {
  return typeof scope === 'string' && (scope === INSTALL_SCOPE || SLUG_PATTERN.test(scope));
}

/** True for an adapter id of the form `<capability>.<name>`. */
export function isAdapterId(id: string): boolean {
  return typeof id === 'string' && ADAPTER_ID_PATTERN.test(id);
}

/** True for a secret NAME under the grammar (upper case, single underscores, no trailing underscore). */
export function isSecretName(name: string): boolean {
  return typeof name === 'string' && NAME_PATTERN.test(name);
}

function forbiddenIn(what: string, value: string): Error | undefined {
  if (typeof value !== 'string') return new Error(`secret ${what} must be a string`);
  // The value itself is never quoted: it may be (part of) a secret.
  if (FORBIDDEN.test(value)) return new Error(`secret ${what} holds a newline, NUL, "=" or "/"; remove it`);
  return undefined;
}

/** Builds a key from its parts; throws, without echoing any part, when one fails the grammar. */
export function secretKey(scope: string, adapterId: string, name: string): SecretKey {
  for (const [what, value] of [
    ['scope', scope],
    ['adapter id', adapterId],
    ['name', name],
  ] as const) {
    const error = forbiddenIn(what, value);
    if (error !== undefined) throw error;
  }
  if (!isSecretScope(scope)) {
    throw new Error('secret scope must be a receptionist slug ([a-z0-9-]{1,32}, no leading "-") or "_install"');
  }
  if (!isAdapterId(adapterId)) throw new Error(`secret adapter id must match ${ADAPTER_ID_GRAMMAR}`);
  if (!isSecretName(name)) {
    throw new Error('secret name must match [A-Z][A-Z0-9]*(_[A-Z0-9]+)* (no double or trailing underscore)');
  }
  return Object.freeze({ scope, adapterId, name });
}

/** Parses `<scope>/<adapter-id>/<NAME>`; throws on a grammar failure or a forbidden character. */
export function parseSecretKey(raw: string): SecretKey {
  if (typeof raw !== 'string') throw new Error('secret key must be a string');
  if (/[\n\r\0=]/.test(raw)) throw new Error('secret key holds a newline, NUL or "="; remove it');
  const parts = raw.split('/');
  if (parts.length !== 3) throw new Error('secret key must have the form <scope>/<adapter-id>/<NAME>');
  const [scope, adapterId, name] = parts as [string, string, string];
  return secretKey(scope, adapterId, name);
}

/** Checks a value before it is written to a file or an environment line; throws without echoing it. */
export function assertSecretValue(value: string): void {
  if (typeof value !== 'string') throw new Error('secret value must be a string');
  // The value itself is never quoted: it is a secret.
  if (FORBIDDEN_IN_VALUE.test(value)) {
    throw new Error('secret value holds a newline, carriage return or NUL; a secret must be a single line');
  }
}

function encodeComponent(component: string): string {
  if (component === INSTALL_SCOPE) return '_X';
  let out = '';
  for (const ch of component) {
    if (ch === '-') out += '_H';
    else if (ch === '.') out += '_P';
    else if (ch === '_') out += '_U';
    else out += ch.toUpperCase();
  }
  return out;
}

function decodeComponent(encoded: string): string | undefined {
  if (encoded === '_X') return INSTALL_SCOPE;
  let out = '';
  for (let i = 0; i < encoded.length; i++) {
    const ch = encoded[i] as string;
    if (ch === '_') {
      const next = encoded[i + 1];
      if (next === 'H') out += '-';
      else if (next === 'P') out += '.';
      else if (next === 'U') out += '_';
      else return undefined;
      i++;
    } else if (/^[A-Z0-9]$/.test(ch)) {
      out += ch.toLowerCase();
    } else {
      return undefined;
    }
  }
  return out;
}

/** The environment variable and `secrets.env` line name of a key. The key is re-checked first. */
export function encodeSecretKey(key: SecretKey): string {
  const checked = secretKey(key.scope, key.adapterId, key.name);
  return `${SECRET_ENV_PREFIX}${encodeComponent(checked.scope)}__${encodeComponent(checked.adapterId)}__${checked.name}`;
}

/** The key an encoded name came from, or undefined when the name is not a canonical encoding. */
export function decodeSecretKey(name: string): SecretKey | undefined {
  if (typeof name !== 'string' || !name.startsWith(SECRET_ENV_PREFIX)) return undefined;
  const rest = name.slice(SECRET_ENV_PREFIX.length);
  const first = rest.indexOf('__');
  if (first < 0) return undefined;
  const second = rest.indexOf('__', first + 2);
  if (second < 0) return undefined;
  const scope = decodeComponent(rest.slice(0, first));
  const adapterId = decodeComponent(rest.slice(first + 2, second));
  const secretName = rest.slice(second + 2);
  if (scope === undefined || adapterId === undefined) return undefined;
  let key: SecretKey;
  try {
    key = secretKey(scope, adapterId, secretName);
  } catch {
    return undefined;
  }
  return encodeSecretKey(key) === name ? key : undefined;
}
