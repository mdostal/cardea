// Types for the code that imports the scan rule table (scripts/scan-rules.mjs): the tests and the lesson checker.
export interface ScanRule {
  name: string;
  test(line: string): boolean;
}
export interface FileRule {
  name: string;
  test(path: string): boolean;
}
export declare function isPlaceholderHost(host: string): boolean;
export declare const RULES: readonly ScanRule[];
export declare const FILE_RULES: readonly FileRule[];
export declare const FIXTURE_ROOT: string;
export declare function denylistRule(entries: readonly string[]): ScanRule;
