// The short codes the side panel shows while nobody approved it (PANT-4315, D197). In memory only: a restart forgets
// them and the panel shows a new one. Rules:
// - the page that asked keeps a secret of 256 bits; the code on the screen is only for the person to type. Knowing the
//   code collects nothing;
// - a code is approved once, its pass is collected once, and both are gone after ten minutes;
// - no list of waiting codes locks the operator out: when it is full the oldest that nobody approved gives way. It holds
//   as many as one address may ask for in ten minutes, so one address alone cannot push out the code being typed.
import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { newPassId } from '../../panel/passes.js';
import { normaliseCode, PAIRING_ALPHABET, PAIRING_LENGTH } from './pairing.js';

export const ASK_MS = 10 * 60_000;
/** How many codes one address may ask for in a minute. */
export const ASKS_PER_MINUTE = 20;
/** A full allowance at once, then what comes back to it in the life of a code. */
export const MOST_AT_ONCE = ASKS_PER_MINUTE * (ASK_MS / 60_000 + 1);

interface Ask {
  code: string;
  secret: Buffer;
  device: string;
  until: number;
  approved?: ApprovedAsk;
}

/** The yes: for which receptionist, by which signed-in browser, and the id its pass will have. */
export interface ApprovedAsk {
  id: string;
  receptionist: string;
  approvedBy: string;
}

const digest = (text: string): Buffer => createHash('sha256').update(text, 'utf8').digest();
const same = (a: Buffer, b: Buffer): boolean => timingSafeEqual(a, b);

export interface PanelAsks {
  /** A new code and the secret its page collects the pass with. */
  start(device: string): { code: string; secret: string };
  /** A person's yes to the code on the screen; undefined when it is unknown, ran out or was approved before. */
  approve(code: string, by: Omit<ApprovedAsk, 'id'>): ApprovedAsk | undefined;
  /** What became of the ask of `secret`; `approved` only once. */
  collect(secret: string): 'waiting' | 'gone' | (ApprovedAsk & { device: string });
}

export function createPanelAsks(now: () => number = Date.now): PanelAsks {
  let asks: Ask[] = [];
  const sweep = () => {
    asks = asks.filter(({ until }) => until > now());
  };
  return {
    start(device) {
      sweep();
      if (asks.length >= MOST_AT_ONCE) {
        const oldest = asks.findIndex(({ approved }) => approved === undefined);
        asks.splice(Math.max(oldest, 0), 1);
      }
      let code = '';
      for (let i = 0; i < PAIRING_LENGTH; i++) code += PAIRING_ALPHABET[randomInt(PAIRING_ALPHABET.length)];
      const secret = randomBytes(32).toString('base64url');
      asks.push({ code, secret: digest(secret), device, until: now() + ASK_MS });
      return { code, secret };
    },
    approve(code, by) {
      sweep();
      const wanted = digest(normaliseCode(code));
      const ask = asks.find((one) => one.approved === undefined && same(digest(one.code), wanted));
      if (ask === undefined) return undefined;
      ask.approved = { ...by, id: newPassId() };
      return ask.approved;
    },
    collect(secret) {
      sweep();
      const wanted = digest(secret);
      const ask = asks.find((one) => same(one.secret, wanted));
      if (ask === undefined) return 'gone';
      if (ask.approved === undefined) return 'waiting';
      asks = asks.filter((one) => one !== ask);
      return { ...ask.approved, device: ask.device };
    },
  };
}
