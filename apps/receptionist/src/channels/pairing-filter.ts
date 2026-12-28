// The keypad side of linking a chat account to a phone (channels plan 4.4): a wrapper around one live
// call's turn handler, put on in the conversation host next to the recording wrapper. Each key press
// is a turn of its own. After a star it holds the next six digits that arrive within twenty seconds,
// and none of them reaches the model or is published in clear.
//
// A right code does not link anything. The caller first hears what would happen, because a person can be
// talked into keying a code somebody else asked for, and only a keyed 1 within twenty seconds makes the
// link. Anything else, also hanging up, leaves the code spent and nothing linked. A 1 keyed before the
// question can have been heard asks it once more.
//
// Digits with no star before them, and codes said aloud, are ordinary conversation.
import type { Clock, ContactRef, ReplyEvent, Turn, TurnHandler } from '@cardea/conversation';
import type { LiveConversation } from '../contracts/channel.js';
import type { PhonePairing, RedeemResult } from './pairing.js';

/** How long after the star the six digits may take, and after the question the 1. */
export const PAIRING_WINDOW_MS = 20_000;
/** A 1 sooner than this after the question was asked cannot be an answer to it. */
export const PAIRING_HEARD_MS = 3_000;

const CODE_DIGITS = 6;

/** The fixed lines a caller hears. None is model-written and none holds a digit of a code. */
export const PAIRING_CALL_LINES = Object.freeze({
  question:
    'Someone with a chat account asked to link that account to this phone. If that was you, press 1 to link it. If somebody else gave you the code, do not press 1.',
  linked: 'Thank you. The chat account is now linked to this phone.',
  notLinked: 'Nothing was linked. How can I help you?',
  wrong: 'That code does not work. Write link in the chat to get a new one. How can I help you?',
  too_many: 'That was too many codes that did not work. Please try again tomorrow. How can I help you?',
  paused: 'Linking is paused for now. Please try again later. How can I help you?',
  claimed: 'I cannot link a chat account from this call, because your carrier does not confirm your number.',
  failed: 'Linking does not work right now, so nothing was linked. How can I help you?',
} satisfies Record<string, string> & Record<Extract<RedeemResult, { ok: false }>['why'], string>);

export interface PairingFilter {
  handler(inner: TurnHandler): TurnHandler;
  /** What is published of a turn this filter holds: its digits covered. Undefined for any other turn. */
  mask(turn: Turn): string | undefined;
  /** True when the last line the caller heard was this filter's, so the model's history has no part of it. */
  spokeLast(): boolean;
}

type State =
  | { at: 'idle' }
  | { at: 'keying'; digits: string; until: number }
  | { at: 'asked'; aliasId: string; since: number; until: number; again: boolean };

const IDLE: State = Object.freeze({ at: 'idle' });
/** The key belongs to the conversation. */
const PASS = Symbol('pass');

/** The keys of a turn that is nothing but key presses. */
function pressesOf(turn: Turn): string | undefined {
  let keys = '';
  for (const part of turn.parts) {
    if (part.type !== 'dtmf') return undefined;
    keys += part.digits;
  }
  return keys === '' ? undefined : keys;
}

const covered = (keys: string): string => keys.replace(/[0-9]/g, '•');

export function createPairingFilter(deps: {
  phone: PhonePairing;
  contact: ContactRef;
  live: Pick<LiveConversation, 'noteActivity' | 'noteExchange'>;
  clock: Clock;
  warn?(error: unknown, message: string): void;
}): PairingFilter {
  const { phone, contact, live, clock } = deps;
  let state: State = IDLE;
  let mine = false;

  const expired = (): boolean => state.at !== 'idle' && clock.now() >= state.until;

  const ask = (aliasId: string, again: boolean): string => {
    const now = clock.now();
    state = { at: 'asked', aliasId, since: now, until: now + PAIRING_WINDOW_MS, again };
    return PAIRING_CALL_LINES.question;
  };

  const redeem = async (code: string): Promise<string> => {
    state = IDLE;
    if (contact.assurance !== 'carrier_attested') return PAIRING_CALL_LINES.claimed;
    const result = await phone.redeem(contact.contactId, code);
    return result.ok ? ask(result.aliasId, false) : PAIRING_CALL_LINES[result.why];
  };

  const answer = async (asked: Extract<State, { at: 'asked' }>, key: string): Promise<string> => {
    const now = clock.now();
    state = IDLE;
    if (key !== '1' || now >= asked.until) return PAIRING_CALL_LINES.notLinked;
    if (now - asked.since < PAIRING_HEARD_MS) {
      return asked.again ? PAIRING_CALL_LINES.notLinked : ask(asked.aliasId, true);
    }
    const linked = await phone.confirm(asked.aliasId, contact.contactId);
    return linked ? PAIRING_CALL_LINES.linked : PAIRING_CALL_LINES.failed;
  };

  /** Takes one key; the line to say, if any, or `PASS`. */
  const press = async (key: string): Promise<string | typeof PASS | undefined> => {
    const now = state;
    if (now.at === 'asked') return answer(now, key);
    const keying = now.at === 'keying' && !expired() ? now : undefined;
    if (key === '*') {
      // Asked again on every star: the setting may have been turned off, or the last code be gone.
      if (!(await phone.active())) {
        state = IDLE;
        return PASS;
      }
      state = { at: 'keying', digits: '', until: clock.now() + PAIRING_WINDOW_MS };
      return undefined;
    }
    if (keying === undefined) {
      state = IDLE;
      return PASS;
    }
    if (!/^[0-9]$/.test(key)) {
      state = IDLE;
      return undefined;
    }
    const digits = keying.digits + key;
    if (digits.length === CODE_DIGITS) return redeem(digits);
    state = { ...keying, digits };
    return undefined;
  };

  const said = (sessionId: string, text: string): ReplyEvent => ({
    type: 'reply',
    reply: { sessionId, parts: [{ type: 'text', text, origin: 'system_notice' }] },
  });

  async function* handle(inner: TurnHandler, turn: Turn, signal: AbortSignal): AsyncGenerator<ReplyEvent> {
    const keys = pressesOf(turn);
    let line: string | undefined;
    let held = false;
    if (keys === undefined) {
      if (state.at === 'asked') {
        // Said instead of keyed: the code is spent. Too late to be an answer, it is ordinary speech.
        const late = expired();
        state = IDLE;
        if (!late) {
          held = true;
          line = PAIRING_CALL_LINES.notLinked;
          live.noteExchange?.({ party: turn });
        }
      }
    } else {
      try {
        for (const key of keys) {
          const result = await press(key);
          if (result === PASS) continue;
          held = true;
          if (result !== undefined) line = result;
        }
      } catch (error) {
        deps.warn?.(error, 'a keyed pairing code could not be checked');
        state = IDLE;
        held = true;
        line = PAIRING_CALL_LINES.failed;
      }
    }
    if (!held) {
      for await (const event of inner(turn, signal)) {
        if (event.type === 'reply') mine = false;
        yield event;
      }
      return;
    }
    live.noteActivity?.();
    if (line === undefined) return;
    if (!signal.aborted) {
      mine = true;
      yield said(turn.sessionId, line);
    }
    // Spoken over before it was said, the question was not heard, and a 1 would answer nothing.
    if (signal.aborted && line === PAIRING_CALL_LINES.question) state = IDLE;
  }

  return {
    handler: (inner) => (turn, signal) => handle(inner, turn, signal),
    mask(turn) {
      const keys = pressesOf(turn);
      if (keys === undefined) return undefined;
      const holding = state.at !== 'idle' && !expired();
      return holding || (keys.length > 1 && keys.startsWith('*')) ? covered(keys) : undefined;
    },
    spokeLast: () => mine,
  };
}
