// Types for the tests that import the release gate (scripts/release-gate.mjs).
import type { Ledger } from './live-checks.mjs';

export declare const BLOCKERS_FILE: string;
export declare function isReleaseVersion(version: unknown): boolean;
export declare function runEvidence(
  root: string,
  entry: { id: string; status?: string; run?: unknown },
): { problem: string; line?: undefined } | { line: string; problem?: undefined };
export declare function checkBlockers(root: string): { problems: string[]; open: string[]; evidence: string[] };
export declare function runGate(
  root?: string,
  options?: { release?: boolean; date?: string },
): {
  problems: string[];
  blocking: string[];
  strict: boolean;
  version: string;
  ledger: Ledger | undefined;
  meeting: { proven: boolean; reason: string };
  evidence: string[];
};
