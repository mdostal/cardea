// In-call knowledge elevation and re-lock filter (PANT-2677).
// Sits between recording/channel and the conversation engine, outside the model:
// - Passphrase checks run in constant time against a Secret from the secret store.
//   The model never sees the passphrase, and `mask(turn)` hides it from transcripts/events.
// - On a match, `currentContact()` returns `assurance: 'verified'` for this session only.
// - An internal call (every party is a verified install contact) starts elevated when enabled.
// - When an outside party is present or joins, `noteOutsideParty()` drops the session back to
//   the caller's own assurance and announces the re-lock.
// - Wrong passphrase attempts are limited (default 3), emit a security event on every attempt,
//   and end/hand off the call on lockout.
import { createHash, timingSafeEqual } from 'node:crypto';
import type { ContactRef, ReplyEvent, Secret, Turn, TurnHandler } from '@cardea/conversation';
import type { EventData } from '../events/types.js';

/** Per-receptionist elevation flags; defined locally so the conversation graph never imports `settings/`. */
export interface ElevationConfig {
  readonly passphrase: boolean;
  readonly internal_call: boolean;
}

/** Secret key for the per-receptionist elevation passphrase in the secret store. */
export const ELEVATION_PASSPHRASE_SECRET = 'elevation.passphrase';

/** Maximum wrong passphrase attempts before the call ends/hands off. */
export const ELEVATION_MAX_ATTEMPTS = 3;

export type ElevationEventData = EventData<'elevation.state'>;

/** Fixed lines spoken outside the model; none contains any passphrase or caller text. */
export const ELEVATION_LINES = Object.freeze({
  unlocked: 'Passphrase accepted. Internal knowledge is now unlocked for this call.',
  wrong: 'That passphrase is not right.',
  lockedOut: 'Too many wrong passphrase attempts. I am ending this call now.',
  relocked: 'An outside party has joined, so internal knowledge is now locked for the rest of this call.',
  refusedOutsideParty: 'Internal knowledge cannot be unlocked while an outside party is present.',
});

export interface PartyPresence {
  readonly verified: boolean;
}

/** True when every party on the call is a verified install contact (operator or team). */
export function isInternalCall(parties: readonly PartyPresence[]): boolean {
  return parties.length > 0 && parties.every((party) => party.verified);
}

export interface ElevationFilter {
  handler(inner: TurnHandler): TurnHandler;
  /** The contact ref for this session right now: `verified` while elevated, else the original contact. */
  currentContact(): ContactRef;
  /** True while the session is currently elevated. */
  isElevated(): boolean;
  /**
   * Called when a meeting gains an unverified party or a channel event reports an outside party.
   * Drops elevation back to the caller's own levels and returns the fixed re-lock announcement
   * when the session was elevated.
   */
  noteOutsideParty(): string | undefined;
  /** Masks any turn that carried a passphrase attempt so it never appears in clear. */
  mask(turn: Turn): string | undefined;
  /** True when the last line spoken was this filter's. */
  spokeLast(): boolean;
}

const SPOKEN_PREFIX = /^(?:passphrase|access\s+code|secret\s+code|unlock\s+code|code)\s*[:-]?\s+(.+)$/i;

function normalise(text: string): string {
  return text.trim().replace(/\s+/g, ' ').toLowerCase();
}

function constantTimeEquals(a: string, b: string): boolean {
  const hashA = createHash('sha256').update(a, 'utf8').digest();
  const hashB = createHash('sha256').update(b, 'utf8').digest();
  return timingSafeEqual(hashA, hashB);
}

function dtmfOf(turn: Turn): string | undefined {
  let digits = '';
  for (const part of turn.parts) {
    if (part.type !== 'dtmf') return undefined;
    digits += part.digits;
  }
  return digits.length > 0 ? digits : undefined;
}

function partyTextOf(turn: Turn): string {
  return turn.parts
    .filter((part): part is Extract<Turn['parts'][number], { type: 'text' }> => part.type === 'text')
    .map((part) => part.text)
    .join(' ')
    .trim();
}

function stripDtmfDelimiters(raw: string): string {
  return raw.replace(/^[#*]+/, '').replace(/#+$/, '');
}

function said(sessionId: string, text: string): ReplyEvent {
  return {
    type: 'reply',
    reply: { sessionId, parts: [{ type: 'text', text, origin: 'system_notice' }] },
  };
}

export function createElevationFilter(deps: {
  contact: ContactRef;
  settings: ElevationConfig;
  loadPassphrase?: () => Promise<Secret | undefined>;
  internalCall?: boolean;
  maxAttempts?: number;
  onEvent?: (data: ElevationEventData) => void;
  onLockout?: () => void;
}): ElevationFilter {
  const { contact, settings, loadPassphrase, onEvent, onLockout } = deps;
  const maxAttempts = deps.maxAttempts ?? ELEVATION_MAX_ATTEMPTS;

  let elevated = false;
  let outsidePartyPresent = false;
  let pendingRelockAnnouncement = false;
  let failedAttempts = 0;
  let lockedOut = false;
  let mine = false;
  const maskedTurns = new WeakSet<Turn>();

  const emit = (data: ElevationEventData): void => {
    onEvent?.(data);
  };

  if (settings.internal_call && deps.internalCall === true) {
    elevated = true;
    emit({ state: 'elevated', method: 'internal_call' });
  }

  const currentContact = (): ContactRef =>
    elevated ? Object.freeze({ contactId: contact.contactId, assurance: 'verified' }) : contact;

  const noteOutsideParty = (): string | undefined => {
    outsidePartyPresent = true;
    if (!elevated) return undefined;
    elevated = false;
    pendingRelockAnnouncement = true;
    emit({ state: 'relocked', method: 'outside_party' });
    return ELEVATION_LINES.relocked;
  };

  async function checkPassphraseTurn(
    turn: Turn,
  ): Promise<{ intercepted: false } | { intercepted: true; line: string; end?: boolean }> {
    if (!settings.passphrase || !loadPassphrase || lockedOut) return { intercepted: false };

    const dtmf = dtmfOf(turn);
    const text = dtmf === undefined ? partyTextOf(turn) : '';

    let candidate: string | undefined;
    let explicitAttempt = false;

    if (dtmf !== undefined) {
      candidate = stripDtmfDelimiters(dtmf);
      explicitAttempt = candidate.length > 0;
    } else if (text.length > 0) {
      const prefixed = SPOKEN_PREFIX.exec(text);
      if (prefixed?.[1]) {
        candidate = prefixed[1];
        explicitAttempt = true;
      } else {
        candidate = text;
        explicitAttempt = false;
      }
    }

    if (candidate === undefined || candidate.length === 0) return { intercepted: false };

    const secret = await loadPassphrase();
    const expected = secret?.reveal();
    if (expected === undefined || expected.length === 0) {
      return { intercepted: false };
    }

    const matched = constantTimeEquals(normalise(candidate), normalise(expected));

    if (!matched && !explicitAttempt) {
      // Ordinary spoken conversation, not a passphrase attempt.
      return { intercepted: false };
    }

    // Either matched or an explicit attempt (DTMF or prefixed spoken code): never let it reach the model.
    maskedTurns.add(turn);

    if (outsidePartyPresent) {
      emit({ state: 'refused', method: 'outside_party' });
      return { intercepted: true, line: ELEVATION_LINES.refusedOutsideParty };
    }

    if (matched) {
      elevated = true;
      failedAttempts = 0;
      emit({ state: 'elevated', method: 'passphrase' });
      return { intercepted: true, line: ELEVATION_LINES.unlocked };
    }

    failedAttempts += 1;
    emit({ state: 'failed', method: 'passphrase', attempts: failedAttempts, maxAttempts });
    if (failedAttempts >= maxAttempts) {
      lockedOut = true;
      elevated = false;
      emit({ state: 'locked_out', method: 'passphrase', attempts: failedAttempts, maxAttempts });
      onLockout?.();
      return { intercepted: true, line: ELEVATION_LINES.lockedOut, end: true };
    }

    return { intercepted: true, line: ELEVATION_LINES.wrong };
  }

  async function* handle(inner: TurnHandler, turn: Turn, signal: AbortSignal): AsyncGenerator<ReplyEvent> {
    if (pendingRelockAnnouncement) {
      pendingRelockAnnouncement = false;
      if (!signal.aborted) {
        mine = true;
        yield said(turn.sessionId, ELEVATION_LINES.relocked);
      }
    }

    const check = await checkPassphraseTurn(turn);
    if (check.intercepted) {
      if (!signal.aborted) {
        mine = true;
        yield said(turn.sessionId, check.line);
        if (check.end) {
          yield { type: 'end', sessionId: turn.sessionId, reason: 'passphrase_lockout' };
        }
      }
      return;
    }

    for await (const event of inner(turn, signal)) {
      if (event.type === 'reply') mine = false;
      yield event;
    }
  }

  return {
    handler: (inner) => (turn, signal) => handle(inner, turn, signal),
    currentContact,
    isElevated: () => elevated,
    noteOutsideParty,
    mask(turn) {
      if (maskedTurns.has(turn)) return '[passphrase redacted]';
      const text = partyTextOf(turn);
      if (SPOKEN_PREFIX.test(text)) return '[passphrase redacted]';
      return undefined;
    },
    spokeLast: () => mine,
  };
}
