// Types for the tests that import the pure parts of the live meeting check (scripts/live/meet-e2e-lib.mjs).
export interface RmsSample {
  at: number;
  rms: number;
}
export interface L1Turn {
  heard?: boolean;
  replySpoken?: boolean;
  firstAudioAt?: number | null;
  end?: number | null;
  rms?: number | null;
}
export interface L1Run {
  time: string;
  gate: string;
  startsAt?: number | null;
  joinedAt?: number | null;
  challenge?: string;
  stopped?: string;
  opening?: { heard?: boolean; replySpoken?: boolean };
  receive?: { tester?: number | null; receptionist?: number | null };
  turns?: L1Turn[];
}
export declare const QUESTIONS: ReadonlyArray<{ file: string; text: string }>;
export declare const BOOKING_LEAD_MS: number;
export declare const BOOKING_LENGTH_MS: number;
export declare const SILENCE_RMS: number;
export declare function isoWithOffset(at: number, offsetMinutes: number): string;
export declare function bookingWindow(now: number): { start: number; end: number };
export declare function heardAs(expected: string, heard: string | null | undefined): boolean;
export declare function forbiddenSwitches(args: readonly string[]): string[];
export declare function aggregateRms(windows: readonly number[]): number;
export declare function firstAudio(
  samples: readonly RmsSample[],
  after: number,
  until?: number,
): { at: number | null; rms: number };
export declare function assessL1(run: L1Run): { status: 'passed' | 'failed'; measurements: Record<string, unknown> };
