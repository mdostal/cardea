// Types for the tests that import the ledger of live checks (scripts/live-checks.mjs).
export interface LiveCheck {
  id: string;
  title?: string;
  criterion?: string;
  status: string;
  date?: string | null;
  evidence?: string | null;
  claims?: string[];
  tickets?: string[];
  commit?: string | null;
  measurements?: Record<string, unknown> | null;
}
export interface Ledger {
  version?: number;
  checks: LiveCheck[];
}
export declare const LEDGER_FILE: string;
export declare const NOT_PROVEN: string;
export declare const STATUSES: string[];
export declare const REQUIRED_CHECK_IDS: string[];
export declare const RELEASE_NOTES_FILES: string[];
export declare function loadLedger(root: string): Ledger | undefined;
export declare function validateLedger(ledger: unknown, requiredIds?: string[]): string[];
export declare function releaseNotesFiles(root: string, patterns?: string[]): string[];
export declare function noteItems(text: string): Array<{ line: number; text: string }>;
export declare function mentions(text: string, phrase: string): boolean;
export declare function checkReleaseNotes(root: string, ledger?: Ledger, patterns?: string[]): string[];
export declare function checkClaims(file: string, text: string, ledger: Ledger | undefined): string[];
export declare function isDate(value: unknown): boolean;
export declare const MEETING_CHECK_ID: string;
export declare const MEETING_L2_CHECK_ID: string;
export declare const MEETING_FRESH_DAYS: number;
export declare const MEETING_JOIN_SECONDS: number;
export declare const MEETING_REPLY_MS: number;
export declare const MEETING_L1_TURNS: number;
export declare function isCommit(value: unknown): boolean;
export declare function isAncestor(root: string, commit: unknown, head?: string): boolean;
export declare function meetingMeasurementProblems(
  measurements: unknown,
  context: { status: string; level: 'L1' | 'L2'; date?: string | null },
): string[];
export declare function meetingEvidence(
  root: string,
  ledger: Ledger | undefined,
  options?: { date?: string; head?: string },
): { proven: boolean; reason: string };
export declare function recordCheck(
  text: string,
  id: string,
  result: {
    status: 'passed' | 'failed';
    date: string;
    evidence: string;
    commit?: string | null;
    measurements?: Record<string, unknown> | null;
  },
): string;
