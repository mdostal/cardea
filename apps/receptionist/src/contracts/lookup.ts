// The `lookup` capability contract (s24-research, proposed D125 (5)): the call screen's look-up of one company host
// heard in a meeting, on the operator's press. Only a host leaves the install, never call text, a name or a word of
// the meeting. What comes back is the page's own description, quoted: data, never an instruction (D38). It goes to
// no model; the operator reads it on the screen through `UntrustedText`.
//
// `lookup.homepage` (the default) reuses the booking brief's `publicCompany` (D109): one HTTPS homepage, no
// redirect, no model. `lookup.none` switches lookups off. A search service (`lookup.search`) is planned and would
// send words heard in a call out of the install, so it waits for its own ticket and is approval-required (D41).
// Nothing here imports the operations layer, settings or control.

export const LOOKUP_CAPABILITY = 'lookup' as const;

/** The default adapter: the company's own homepage. */
export const LOOKUP_HOMEPAGE_ID = 'lookup.homepage' as const;
/** The adapter that looks nothing up. */
export const LOOKUP_NONE_ID = 'lookup.none' as const;

/** The longest a lookup waits for the page; after it the lookup `failed`. */
export const LOOKUP_TIMEOUT_MS = 10_000;

/** The longest description shown, in characters; a longer one is cut. */
export const LOOKUP_DESCRIPTION_CHARS = 500;

/**
 * What one lookup found: the page's description and the page it came from, `nothing` when the page has none (or
 * answered with a redirect, an error or something that is not a page), `failed` when it could not be read in time,
 * and `off` when the receptionist looks nothing up.
 */
export type LookupResult =
  | { kind: 'found'; description: string; source: string }
  | { kind: 'nothing' }
  | { kind: 'failed' }
  | { kind: 'off' };

export interface Lookup {
  /** Looks up `host`, a registrable public domain the caller has already checked. Never throws. */
  homepage(host: string): Promise<LookupResult>;
}
