// The one place a script reads the operator token of a Cardea home (PANT-4968). It asks the product's own
// reader (apps/receptionist/src/home/token.ts, from the built `dist`), so no script opens the home's secrets
// file by name or picks the token out with a pattern of its own.
//
// The token is returned to the caller in memory and is never printed or written here. Scripts use it to call
// the operator API of the home they just made, on this machine's loopback.

const BUILT_READER = new URL('../../apps/receptionist/dist/home/token.js', import.meta.url);

/**
 * The operator token of the home at `home`, or undefined when the home holds none.
 * Needs a build (`npm run build`): the reader is the product's.
 */
export async function operatorToken(home) {
  const { readOperatorToken } = await import(BUILT_READER.href);
  try {
    return readOperatorToken(home).reveal();
  } catch {
    return undefined;
  }
}
