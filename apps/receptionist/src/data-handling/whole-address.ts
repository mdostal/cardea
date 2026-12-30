// Whether a text names an address. By itself, so that the install's own store can ask it too.
/** Characters that continue an address on either side: a longer address is a different person. */
const LOCAL_PART = /[a-z0-9._%+-]/;
const DOMAIN_PART = /[a-z0-9-]/;
const LABEL_START = /[a-z0-9]/;

/** True when `text` holds `address` (lower case) as a whole address, not inside a longer one. */
export function holdsWholeAddress(text: string, address: string): boolean {
  const lower = text.toLowerCase();
  for (let at = lower.indexOf(address); at >= 0; at = lower.indexOf(address, at + 1)) {
    const before = lower[at - 1] ?? '';
    const after = lower[at + address.length] ?? '';
    const next = lower[at + address.length + 1] ?? '';
    if (LOCAL_PART.test(before) || DOMAIN_PART.test(after)) continue;
    if (after === '.' && LABEL_START.test(next)) continue;
    return true;
  }
  return false;
}
