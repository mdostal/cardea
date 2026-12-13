// Opaque route ids (S1.69). A route id is the only thing in a public path that selects a
// receptionist. It is 128 random bits, so it cannot be guessed, and it is looked up in the registry's
// `route_bindings` table and nowhere else: a receptionist's slug or id in its place finds nothing.
import { randomBytes } from 'node:crypto';

/** RFC 4648 base32, lowercase, no padding. */
const ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567';

export const ROUTE_ID_LENGTH = 26;

// 26 characters carry 130 bits; the last one holds the final 3 bits and two zero bits, so only
// eight letters can end a route id. Anything else is not something `newRouteId` produced.
const ROUTE_ID_GRAMMAR = /^[a-z2-7]{25}[aeimquy4]$/;

/** A new route id: 128 bits from the system's random source as 26 lowercase base32 characters. */
export function newRouteId(): string {
  return encodeRouteId(randomBytes(16));
}

/**
 * The route id of 16 given bytes. For trusted code that must name the same route on every start
 * (the development phone launcher derives the bytes from a secret); everything else uses `newRouteId`.
 */
export function encodeRouteId(bytes: Uint8Array): string {
  if (bytes.length !== 16) throw new RangeError('a route id is made of exactly 16 bytes');
  let out = '';
  let buffer = 0;
  let bits = 0;
  for (const byte of bytes) {
    buffer = (buffer << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += ALPHABET[(buffer >> bits) & 31];
    }
    buffer &= (1 << bits) - 1;
  }
  // 128 = 25 * 5 + 3: three bits are left, padded on the right with two zero bits.
  out += ALPHABET[(buffer << (5 - bits)) & 31];
  return out;
}

/**
 * Returns `input` when it has the shape of a route id, otherwise `undefined`. Untrusted input: the
 * check is on type, length and alphabet only, and the result says nothing about whether the id is
 * bound. An uppercase string, a shorter or longer one and an ordinary slug do not parse.
 */
export function parseRouteId(input: unknown): string | undefined {
  return typeof input === 'string' && ROUTE_ID_GRAMMAR.test(input) ? input : undefined;
}
