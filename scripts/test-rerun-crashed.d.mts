// Types for the tests that import the verify test step (scripts/test-rerun-crashed.mjs).
export interface RunReport {
  modules: Array<{ file: string; state: string; failedTests: string[]; errors: string[] }>;
  errors: Array<{ message: string; cause: string | null }>;
}
export interface CrashedFile {
  file: string;
  signal: string;
}
export declare const CRASH_SIGNALS: readonly string[];
export declare function parseWorkerCrash(error: {
  message: string;
  cause: string | null;
}): { signal: string; files: string[] } | null;
export declare function classifyRun(report: RunReport): {
  crashed: CrashedFile[];
  failed: string[];
  unfinished: string[];
  otherErrors: string[];
};
export declare function planAfterFirstRun(
  exitCode: number,
  report: RunReport | null,
  cwd?: string,
):
  | { action: 'pass'; lines: string[] }
  | { action: 'fail'; lines: string[] }
  | { action: 'rerun'; files: CrashedFile[]; lines: string[] };
export declare function judgeRerun(
  files: CrashedFile[],
  exitCode: number,
  report: RunReport | null,
  cwd?: string,
): { pass: boolean; lines: string[] };
