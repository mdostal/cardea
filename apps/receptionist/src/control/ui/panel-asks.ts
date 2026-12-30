// The short codes the side panel shows while nobody approved it (PANT-4315, D197). In memory only: a restart forgets
// them and the panel shows a new one. Rules:
// - the page that asked keeps a secret of 256 bits; the code on the screen is only for the person to type. Knowing the
//   code collects nothing;
// - a code is approved once, its pass is collected once, and both are gone after ten minutes;
// - when many wait, a new one is refused and none is dropped, so nobody can push out the code a person is typing.
import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { normaliseCode, PAIRING_ALPHABET, PAIRING_LENGTH } from './pairing.js';

export const ASK_MS = 10 * 60_000;
const MOST_AT_ONCE = 32;

interface Ask {
  code: string;
  secret: Buffer;
  device: string;
  until: number;
  /** The receptionist it was approved for. */
  receptionist?: string;
}

const digest = (text: string): Buffer => createHash('sha256').update(text, 'utf8').digest();
const same = (a: Buffer, b: Buffer): boolean => timingSafeEqual(a, b);

export interface PanelAsks {
  /** A new code and the secret its page collects the pass with; undefined while too many wait. */
  start(device: string): { code: string; secret: string } | undefined;
  /** A person's yes to the code on the screen; false when it is unknown, ran out or was approved before. */
  approve(code: string, receptionist: string): boolean;
  /** What became of the ask of `secret`; `approved` only once. */
  collect(secret: string): 'waiting' | 'gone' | { receptionist: string; device: string };
}

export function createPanelAsks(now: () => number = Date.now): PanelAsks {
  let asks: Ask[] = [];
  const sweep = () => {
    asks = asks.filter(({ until }) => until > now());
  };
  return {
    start(device) {
      sweep();
      if (asks.length >= MOST_AT_ONCE) return undefined;
      let code = '';
      for (let i = 0; i < PAIRING_LENGTH; i++) code += PAIRING_ALPHABET[randomInt(PAIRING_ALPHABET.length)];
      const secret = randomBytes(32).toString('base64url');
      asks.push({ code, secret: digest(secret), device, until: now() + ASK_MS });
      return { code, secret };
    },
    approve(code, receptionist) {
      sweep();
      const wanted = digest(normaliseCode(code));
      const ask = asks.find((one) => one.receptionist === undefined && same(digest(one.code), wanted));
      if (ask === undefined) return false;
      ask.receptionist = receptionist;
      return true;
    },
    collect(secret) {
      sweep();
      const wanted = digest(secret);
      const ask = asks.find((one) => same(one.secret, wanted));
      if (ask === undefined) return 'gone';
      if (ask.receptionist === undefined) return 'waiting';
      asks = asks.filter((one) => one !== ask);
      return { receptionist: ask.receptionist, device: ask.device };
    },
  };
}
