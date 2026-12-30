// A quiet party is spoken to before anything ends (PANT-4143). After a while of quiet the application's line is
// said once ("Are you still there?"). Only when quiet goes on after it does the silence limit end the conversation,
// with the application's goodbye. The line itself is not the party speaking. A party who asked for a moment gets one.
import type { ConversationState } from './types.js';

/** What the application says to a party that went quiet. */
export interface QuietLines {
  /** Quiet this long gets `line`, once until the party speaks again. Not below `maxSilenceMs`: no line is said. */
  afterMs: number;
  line(state: Readonly<ConversationState>): string;
  /** Quiet this long after `line` ends the conversation; at most `maxSilenceMs`. */
  thenMs: number;
  /** The last line of a conversation the silence limit ends, in place of `scriptedLines.limit`. */
  goodbye(state: Readonly<ConversationState>): string;
}

/** What a party who asked for a moment gets on top, before the line and before the end. */
export const MOMENT_MS = 20_000;

const ASKS_FOR_A_MOMENT =
  /\b(?:hold on|hang on|bear with me|(?:one|just a|give me a|wait a) (?:moment|minute|second|sec|min))\b[^?]*$/i;

/** Whether they asked for a moment, wherever in the line. */
export const asksForAMoment = (said: string): boolean => ASKS_FOR_A_MOMENT.test(said);

export interface QuietWatch {
  /** The party said something: the line may be said again, and what they said may ask for a moment. */
  heard(text: string): void;
  /** The line is due after this much quiet. */
  due(silentMs: number): boolean;
  said(): void;
  /** The quiet that counts against `maxSilenceMs`. */
  counted(silentMs: number): number;
}

export function createQuietWatch(quiet: QuietLines | undefined, maxSilenceMs: number): QuietWatch {
  let asked = false;
  let moment = 0;
  const after = quiet?.afterMs ?? Number.POSITIVE_INFINITY;
  const spent = maxSilenceMs - Math.min(maxSilenceMs, quiet?.thenMs ?? maxSilenceMs);
  return {
    heard(text) {
      asked = false;
      moment = quiet !== undefined && asksForAMoment(text) ? MOMENT_MS : 0;
    },
    due: (silentMs) => !asked && after < maxSilenceMs && silentMs >= after + moment,
    said() {
      asked = true;
      moment = 0;
    },
    counted: (silentMs) => Math.max(0, silentMs - moment + (asked ? spent : 0)),
  };
}
