import type { Finding } from './security-rules.mjs';

export interface AllowEntry {
  path: string;
  rules: string[];
  reason: string;
  reviewed: string;
  expires: string;
  at: number;
  matcher: RegExp;
}
export function patternOf(path: string): RegExp;
export function readAllowList(text: string, today: string): { entries: AllowEntry[]; problems: string[] };
export function judge(
  files: Map<string, Finding[]>,
  entries: AllowEntry[],
  options?: { whole?: boolean },
): { refused: Array<Finding & { path: string }>; stale: string[] };
export const SELF: string[];
export function gateFindingsUnder(top: string): { found: Array<Finding & { path: string }>; files: number };
/** Problems for allow entries that list a gate rule and match a path the download archive holds. */
export function gateEntriesInArchive(entries: AllowEntry[], archived: string[]): string[];
