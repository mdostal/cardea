// Whether a value looks like a key or token. A leaf module, so a conversation can use it too (S16-09).

/** Shapes of well-known provider keys and tokens. A match anywhere in a value refuses it. */
const TOKEN_PREFIXES = [
  /sk-(?:ant-|proj-|svcacct-)?[A-Za-z0-9_-]{20,}/,
  /gh[pousr]_[A-Za-z0-9]{30,}/,
  /github_pat_[A-Za-z0-9_]{30,}/,
  /glpat-[A-Za-z0-9_-]{20,}/,
  /xox[abposr]-[A-Za-z0-9-]{10,}/,
  /(?:AKIA|ASIA)[0-9A-Z]{16}/,
  /AIza[0-9A-Za-z_-]{35}/,
  /[rs]k_(?:live|test)_[A-Za-z0-9]{16,}/,
  /SG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}/,
  /(?:AC|SK)[0-9a-f]{32}/,
  /eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/,
  /-{5}BEGIN [A-Z ]*PRIVATE KEY-{5}/,
].map((pattern) => new RegExp(`(?<![A-Za-z0-9_-])${pattern.source}`));

/** One unbroken run of 20 or more key characters, as in a hex or base64 secret. */
const LONG_RUN = /[A-Za-z0-9+/=]{20,}/g;

/**
 * Whether `value` looks like a key or token: a well-known prefix, or a word of 32 or more key
 * characters with a run of 20 or more that holds both letters and digits. Ordinary names, sentences
 * and slugs (short words joined by "-") do not.
 */
export function isTokenShaped(value: string): boolean {
  if (TOKEN_PREFIXES.some((pattern) => pattern.test(value))) return true;
  return value
    .split(/\s+/)
    .some(
      (word) =>
        /^[A-Za-z0-9+/=_.-]{32,}$/.test(word) &&
        [...word.matchAll(LONG_RUN)].some((run) => /[A-Za-z]/.test(run[0]) && /[0-9]/.test(run[0])),
    );
}
