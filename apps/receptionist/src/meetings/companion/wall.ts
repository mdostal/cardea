// The wall between the inside and the outside step (s18-room-writer, D58, D108, proposed D120). The real wall is
// the outside step's input type: it has no field for inside text, and its reader is built with the outside
// audience (outside.ts). This is the net behind it. Every string the inside step produces for a call is registered
// here, and before each model call of the outside step its whole input is checked against them: on any match the
// call is refused before the model, and the refusal is recorded.
//
// What was really said in the call is registered too, from the hearing path. An inside note may quote the call
// ("they said we would come back to pricing"), and the room may of course hear what the room said: words of an
// inside string count only where they are not also words somebody said in the call. The check catches copying,
// not paraphrase; it is a net, never the wall.
import { MEETING_ACTION, writeAudit } from '../../log/audit.js';
import type { Store } from '../../store/sqlite.js';
import { plain } from '../behaviour/text.js';

/** How many words in a row of an inside string make a match. Shorter inside strings match only whole. */
export const WALL_RUN_WORDS = 5;
/** An inside string with fewer plain characters than this is not registered: "yes", "pricing" or a name. */
export const WALL_MIN_CHARS = 12;
/** The most inside strings kept for one call; the oldest go first. */
export const WALL_MAX_STRINGS = 500;

/** Which part of the outside input matched. Recorded; the text never is. */
export const WALL_FIELDS = ['transcript', 'knowledge', 'ask_about', 'own_lines'] as const;
export type WallField = (typeof WALL_FIELDS)[number];

/** A refused outside call: when, and which part of the input carried inside text. */
export interface WallRefusal {
  at: number;
  field: WallField;
}

/** Raised by the outside step when the wall refuses its input; no model was called. */
export class WallRefused extends Error {
  readonly field: WallField;
  constructor(field: WallField) {
    super('the outside step was handed inside text and was refused before the model');
    this.name = 'WallRefused';
    this.field = field;
  }
}

/** The inside step's side of the net: it can add, and nothing else. It cannot read, trigger or time anything. */
export interface InsideOutput {
  /** Every string the inside step writes for this call: notes, topics, ids, the lot. */
  register(text: string): void;
}

/** The hearing path's side: what somebody in the call really said. */
export interface CallHearing {
  heard(text: string): void;
}

/** One call's register. The outside step only checks against it; it never reads what is in it. */
export interface CallWall extends InsideOutput, CallHearing {
  /** The first part of `input` that carries inside text, or undefined when it is clean. */
  check(input: Readonly<Record<WallField, readonly string[]>>): WallField | undefined;
}

const words = (text: string): string[] => plain(text).split(' ').filter(Boolean);

/** The runs of `WALL_RUN_WORDS` words of `list`, or the whole of it when it is shorter. */
function runs(list: readonly string[]): string[] {
  if (list.length <= WALL_RUN_WORDS) return [list.join(' ')];
  const out: string[] = [];
  for (let i = 0; i + WALL_RUN_WORDS <= list.length; i++) out.push(list.slice(i, i + WALL_RUN_WORDS).join(' '));
  return out;
}

export function createCallWall(): CallWall {
  /** Each inside string as its runs of words. */
  const inside: string[][] = [];
  /** What was said in the call, plain, one space around each line, so a run is found as whole words. */
  let said = ' ';
  const held = (haystack: string, run: string) => haystack.includes(` ${run} `);
  return {
    register(text) {
      const list = words(text);
      if (list.join(' ').length < WALL_MIN_CHARS) return;
      inside.push(runs(list));
      if (inside.length > WALL_MAX_STRINGS) inside.shift();
    },
    heard(text) {
      const line = words(text).join(' ');
      if (line !== '') said += `${line} `;
    },
    check(input) {
      for (const field of WALL_FIELDS) {
        for (const text of input[field]) {
          const haystack = ` ${words(text).join(' ')} `;
          if (haystack.trim() === '') continue;
          for (const string of inside) if (string.some((run) => held(haystack, run) && !held(said, run))) return field;
        }
      }
      return undefined;
    },
  };
}

/**
 * Records a refusal in the audit log as a meeting action, by the system. Typed columns only: the meeting and the
 * action. Neither the field nor any text is written, so the record itself carries nothing inside.
 */
export function recordWallRefusal(store: Store, receptionistId: string, meetingId: string) {
  return async (refusal: WallRefusal): Promise<void> => {
    await writeAudit(store, {
      kind: MEETING_ACTION,
      actor: 'system',
      receptionistId,
      subjectId: meetingId,
      action: 'companion_wall_refused',
      at: new Date(refusal.at).toISOString(),
    });
  };
}
