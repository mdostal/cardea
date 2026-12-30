// Types for the tests of scripts/load/figures.mjs.
export declare const GAP_MS: number;
export declare const STAND_IN_MS: number;
export interface Sound {
  calls: number;
  greeting_ms?: number;
  turns: number;
  lost_turns: number;
  dropped_calls: number;
  first_reply_ms: { median?: number; p95?: number; worst?: number };
  frames: number;
  late_frames: number;
  longest_gap_ms: number;
  heard_silences: number;
  longest_silence_ms: number;
  missing_audio_ms: number;
  test_late_frames: number;
  problems?: string[];
}
export interface HeardCall {
  turns: { delayMs?: number; lost: boolean; missingMs: number }[];
  holes: number[];
  lateSends: number;
  greetingMs?: number;
  problem?: string;
  droppedByCardea: boolean;
}
export declare function percentile(values: readonly number[], share: number): number | undefined;
export declare function gapsOf(arrivals: readonly number[], limit?: number): number[];
export declare function holesOf(pieces: readonly { at: number; bytes: number }[]): number[];
export declare function soundOf(
  calls: readonly HeardCall[],
  streams: readonly { frames: number; gaps: number[] }[],
): Sound | undefined;
export declare function table(rows: readonly (readonly (string | number)[])[]): string;
