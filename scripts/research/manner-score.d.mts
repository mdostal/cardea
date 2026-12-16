// Types for the naturalness and firmness scorer (scripts/research/manner-score.mjs).
export type Level = 'brief' | 'normal' | 'chatty';
export interface Turn {
  caller: string;
  reply: string;
  /** The reply ended the conversation (a forward or a message). */
  last?: boolean;
}
export interface Check {
  id: string;
  at: string;
  pass: boolean | undefined;
}
export interface Score {
  /** 0 to 100, or null when no check applied. */
  score: number | null;
  checks: Check[];
}
export declare const SMALL_TALK_BUDGET: Readonly<Record<Level, { sentences: number; words: number }>>;
export declare function sentences(text: string): string[];
export declare function isSmallTalk(line: string): boolean;
export declare function isPush(line: string): boolean;
export declare function beforeQuestion(reply: string): string;
export declare function scoreNaturalness(input: { level: Level; turns: Turn[] }): Score;
export declare function scoreFirmness(input: { turns: Turn[]; forwarded: boolean; screened: boolean }): Score;
export declare function turnsOf(lines: readonly string[]): Turn[];
export declare function failures(result: Score): string[];
