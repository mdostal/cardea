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
export declare function isDate(value: unknown): boolean;
