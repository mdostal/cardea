// Types for the tests of scripts/load/limits.mjs.
import type { Sound } from './figures.mjs';
export declare const STOP: Readonly<{
  askLiveEveryMs: number;
  availableMb: number;
  temperatureC: number;
  freeDiskGb: number;
}>;
export interface Machine {
  processor_percent: number;
  least_available_mb: number;
  swap_grown_mb: number;
  hottest_c?: number;
  throttled?: boolean;
  disk_busy_percent?: number;
}
export interface Judged {
  verdict: 'fine' | 'slower' | 'too much';
  reasons: { kind: 'memory' | 'processor' | 'heat' | 'card' | 'sound'; level: number; text: string }[];
}
export declare function stopFor(now: {
  availableMb?: number;
  temperatureC?: number;
  freeDiskGb?: number;
}): string | undefined;
export declare function judge(part: { sound?: Sound; machine: Machine; job?: string }, one?: { sound?: Sound }): Judged;
export declare function firstToBreak(parts: readonly ({ name: string } & Partial<Judged>)[]): string;
export declare function idleThatFit(availableMb: number, perInstallMb: number): number;
