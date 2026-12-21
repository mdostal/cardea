// Whether the receptionist can hear the meeting (PANT-2804). Pure: looks and times in, a change out.
//
// A meeting where nothing reaches it is not a quiet meeting. Two things say it is deaf:
// - captions are off (or gone) for `lostAfterMs` in a row: nothing said can reach it at all;
// - somebody else is shown speaking for `lostAfterMs` in all, and not one of their words came through
//   (the captions are empty, or show only the receptionist's own lines).
// A word from somebody else that came through, or captions back on after they were off, is hearing again.
// Each change is told once: `lost`, then `restored`, then `lost` again only after a new stretch.
import type { MeetingHearingSample } from '../contracts/meeting.js';

/** How long it may be deaf before it says so (`lostAfterMs`'s default). */
export const HEARING_LOST_MS = 20_000;
/** A gap between two looks longer than this counts as this much: a stalled tab is not speech heard. */
const LOOK_MAX_MS = 2_000;

/** Why it is deaf: the reason of a `hearing_lost` meeting state. */
export type HearingCause = 'captions_off' | 'speech_not_captioned';

export type HearingChange = { kind: 'lost'; cause: HearingCause } | { kind: 'restored' };

export interface HearingMonitor {
  /** One look of the way in. */
  sample(sample: MeetingHearingSample): HearingChange | undefined;
  /** Somebody else's words came through. */
  heard(): HearingChange | undefined;
  /** A new room or a new start: nothing before counts. */
  reset(): void;
  /** Whether it is deaf now. */
  deaf(): boolean;
}

export function createHearingMonitor(deps: { now(): number; lostAfterMs?: number }): HearingMonitor {
  const lostAfterMs = deps.lostAfterMs ?? HEARING_LOST_MS;
  let offSince: number | undefined;
  /** Time somebody else was shown speaking since their words last came through. */
  let unheardMs = 0;
  let lastLook: number | undefined;
  let lost: HearingCause | undefined;

  const restore = (): HearingChange | undefined => {
    unheardMs = 0;
    if (lost === undefined) return undefined;
    lost = undefined;
    return { kind: 'restored' };
  };

  return {
    sample({ captionsOn, othersSpeaking }) {
      const now = deps.now();
      const step = lastLook === undefined ? 0 : Math.min(Math.max(now - lastLook, 0), LOOK_MAX_MS);
      lastLook = now;
      if (!captionsOn) offSince ??= now;
      else {
        const wasOff = offSince !== undefined;
        offSince = undefined;
        if (wasOff && lost === 'captions_off') {
          lost = undefined;
          unheardMs = 0;
          return { kind: 'restored' };
        }
      }
      if (othersSpeaking) unheardMs += step;
      if (lost !== undefined) return undefined;
      if (offSince !== undefined && now - offSince >= lostAfterMs) {
        lost = 'captions_off';
        return { kind: 'lost', cause: lost };
      }
      if (unheardMs >= lostAfterMs) {
        lost = 'speech_not_captioned';
        return { kind: 'lost', cause: lost };
      }
      return undefined;
    },
    heard() {
      // Words that came through while captions are off cannot be: the look decides then.
      if (offSince !== undefined) return undefined;
      return restore();
    },
    reset() {
      offSince = undefined;
      unheardMs = 0;
      lastLook = undefined;
      lost = undefined;
    },
    deaf: () => lost !== undefined,
  };
}
