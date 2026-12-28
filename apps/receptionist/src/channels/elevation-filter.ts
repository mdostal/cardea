// In-call passphrase unlock and re-lock filter (PANT-2677), limited to one contact's own records (D94).
// Sits between recording/channel and the conversation engine, outside the model:
// - The passphrase is read from the secret store as the session starts; only its digest is kept. Every
//   comparison runs in constant time. The model never sees the phrase, and `mask(turn)` hides any turn
//   that carries an attempt from transcripts and events, synchronously, before anything keeps the turn.
// - On a match, `recordsContact()` returns the same contact with `assurance: 'verified'` for this session
//   only. The host passes it to the reads of that contact's own records and to nothing else: every other
//   access and every action keeps the channel's assurance (D94).
// - An internal call (every party is a verified install contact) starts unlocked when enabled.
// - When anyone else is present or joins, `noteOutsideParty()` re-locks and announces it; no unlock is
//   offered for the rest of the session.
// - At most three passphrase attempts per session, never reset: the third failure ends the call, and any
//   attempt after it is masked and refused, even a correct one.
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

/** Maximum wrong passphrase attempts before the call ends/hands off (D94). */
export const ELEVATION_MAX_ATTEMPTS = 3;

/** What is published or kept of a turn that carried a passphrase attempt. */
export const PASSPHRASE_REDACTED = '[passphrase redacted]';

export type ElevationEventData = EventData<'elevation.state'>;

/** Fixed lines spoken outside the model; none contains any passphrase or caller text. */
export const ELEVATION_LINES = Object.freeze({
  unlocked: 'Passphrase accepted. I can now go over your own records with you on this call.',
  wrong: 'That passphrase is not right.',
  lockedOut: 'Too many wrong passphrase attempts. I am ending this call now.',
  relocked: 'Someone else has joined, so your records are locked again for the rest of this call.',
  refusedOutsideParty: 'Your records cannot be unlocked while someone else is on the call.',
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
  /**
   * The contact for reads of this contact's own records: `verified` while unlocked, else the original
   * contact. The contact id never changes. Never use it for any other access or for an action (D94).
   */
  recordsContact(): ContactRef;
  /** True while the session is currently unlocked. */
  isElevated(): boolean;
  /**
   * Called when anyone else is present or joins (a meeting participant, another speaker). Re-locks,
   * refuses any later unlock, and returns the fixed re-lock announcement when the session was unlocked.
   */
  noteOutsideParty(): string | undefined;
  /** Covers any turn that carries a passphrase attempt so the phrase never appears in clear. */
  mask(turn: Turn): string | undefined;
  /** True when the last line spoken was this filter's. */
  spokeLast(): boolean;
  /**
   * Whether the words heard so far may go to the model before the turn is final (PANT-3435): never when the
   * turn is an attempt, or when its end could be the start of the passphrase still being said.
   */
  mayAnticipate(turn: Turn): boolean;
}

/** The shortest start of the passphrase that holds back an early model call; shorter ones say nothing of it. */
const PHRASE_START_MIN = 3;

// A spoken attempt names itself ("passphrase ...", "my code is ..."). A wrong phrase said with no such cue is
// ordinary speech: nothing can tell it from any other line, so it is neither counted nor covered.
const SPOKEN_PREFIX =
  /^(?:my\s+)?(?:passphrase|pass\s+phrase|access\s+code|secret\s+code|unlock\s+code|code)(?:\s+is)?\s*[:-]?\s+(.+)$/i;

/** Letters and digits only, case-folded: "Cedar-bridge 42." and "cedar bridge 42" are the same phrase. */
function normalise(text: string): string {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '');
}

function digestOf(text: string): Buffer {
  return createHash('sha256').update(text, 'utf8').digest();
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

/** A turn read for the passphrase: an attempt, and whether it matched. */
interface Attempt {
  readonly matched: boolean;
}

export function createElevationFilter(deps: {
  contact: ContactRef;
  settings: ElevationConfig;
  /** The passphrase as read from the secret store when the session started; only its digest is kept. */
  passphrase?: Secret | undefined;
  internalCall?: boolean;
  /** Others may be present from the start (a meeting): no passphrase unlock is offered at all. */
  sharedRoom?: boolean;
  maxAttempts?: number;
  onEvent?: (data: ElevationEventData) => void;
  onLockout?: () => void;
}): ElevationFilter {
  const { contact, settings, onEvent, onLockout } = deps;
  const maxAttempts = deps.maxAttempts ?? ELEVATION_MAX_ATTEMPTS;
  const phrase = settings.passphrase ? normalise(deps.passphrase?.reveal() ?? '') : '';
  const expected = phrase.length > 0 ? digestOf(phrase) : undefined;
  const phraseLength = phrase.length;
  // The digests of the phrase's starts, so the words heard so far can be checked without keeping the phrase.
  const starts = new Set<string>();
  for (let length = Math.min(PHRASE_START_MIN, phraseLength); length > 0 && length <= phraseLength; length++) {
    starts.add(digestOf(phrase.slice(0, length)).toString('hex'));
  }
  const endsWithStart = (text: string): boolean => {
    for (let length = Math.min(PHRASE_START_MIN, phraseLength); length > 0 && length <= phraseLength; length++) {
      if (text.length >= length && starts.has(digestOf(text.slice(text.length - length)).toString('hex'))) return true;
    }
    return false;
  };

  let elevated = false;
  let outsidePartyPresent = deps.sharedRoom === true;
  let pendingRelockAnnouncement = false;
  let failedAttempts = 0;
  let lockedOut = false;
  let mine = false;
  const read = new WeakMap<Turn, Attempt | null>();

  const emit = (data: ElevationEventData): void => {
    onEvent?.(data);
  };

  if (settings.internal_call && deps.internalCall === true) {
    elevated = true;
    emit({ state: 'elevated', method: 'internal_call' });
  }

  const equalsPhrase = (candidate: string): boolean =>
    expected !== undefined && timingSafeEqual(digestOf(candidate), expected);

  /** Every window of the phrase's length is compared, so a phrase inside a sentence is found too. */
  const containsPhrase = (text: string): boolean => {
    if (expected === undefined || text.length < phraseLength) return false;
    let found = false;
    for (let at = 0; at + phraseLength <= text.length; at++) {
      if (equalsPhrase(text.slice(at, at + phraseLength))) found = true;
    }
    return found;
  };

  /** Synchronous, so the recording and the event stream can cover the turn before anything keeps it. */
  const attemptOf = (turn: Turn): Attempt | undefined => {
    const known = read.get(turn);
    if (known !== undefined) return known ?? undefined;
    let attempt: Attempt | undefined;
    if (expected !== undefined) {
      const dtmf = dtmfOf(turn);
      if (dtmf !== undefined) {
        const candidate = normalise(stripDtmfDelimiters(dtmf));
        if (candidate.length > 0) attempt = { matched: equalsPhrase(candidate) };
      } else {
        const text = partyTextOf(turn);
        const prefixed = SPOKEN_PREFIX.exec(text);
        if (containsPhrase(normalise(text))) attempt = { matched: true };
        else if (prefixed?.[1] && normalise(prefixed[1]).length > 0) attempt = { matched: false };
      }
    }
    read.set(turn, attempt ?? null);
    return attempt;
  };

  const recordsContact = (): ContactRef =>
    elevated ? Object.freeze({ contactId: contact.contactId, assurance: 'verified' }) : contact;

  const noteOutsideParty = (): string | undefined => {
    outsidePartyPresent = true;
    if (!elevated) return undefined;
    elevated = false;
    pendingRelockAnnouncement = true;
    emit({ state: 'relocked', method: 'outside_party' });
    return ELEVATION_LINES.relocked;
  };

  function checkPassphraseTurn(
    turn: Turn,
  ): { intercepted: false } | { intercepted: true; line: string; end?: boolean } {
    if (!settings.passphrase) return { intercepted: false };
    const attempt = attemptOf(turn);
    // Ordinary conversation, not a passphrase attempt.
    if (attempt === undefined) return { intercepted: false };

    // From here on the turn never reaches the model, and `mask` covers it.
    if (lockedOut) return { intercepted: true, line: ELEVATION_LINES.lockedOut, end: true };

    if (outsidePartyPresent) {
      emit({ state: 'refused', method: 'outside_party' });
      return { intercepted: true, line: ELEVATION_LINES.refusedOutsideParty };
    }

    if (attempt.matched) {
      if (!elevated) {
        elevated = true;
        emit({ state: 'elevated', method: 'passphrase' });
      }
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

    const check = checkPassphraseTurn(turn);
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

  const mask = (turn: Turn): string | undefined => {
    if (settings.passphrase && attemptOf(turn) !== undefined) return PASSPHRASE_REDACTED;
    if (SPOKEN_PREFIX.test(partyTextOf(turn))) return PASSPHRASE_REDACTED;
    return undefined;
  };

  return {
    handler: (inner) => (turn, signal) => handle(inner, turn, signal),
    recordsContact,
    isElevated: () => elevated,
    noteOutsideParty,
    mask,
    mayAnticipate(turn) {
      if (dtmfOf(turn) !== undefined || mask(turn) !== undefined) return false;
      return !endsWithStart(normalise(partyTextOf(turn)));
    },
    spokeLast: () => mine,
  };
}
