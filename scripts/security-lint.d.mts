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
/** One exact line of one file that a gate rule may match, with the reason. */
export interface ListedLine {
  path: string;
  rule: string;
  text: string;
  reason: string;
  reviewed?: string;
}
export type Listed = Finding & { reason: string };
export function readListedLines(text: string): { lines: ListedLine[]; problems: string[] };
export function apartListed(
  path: string,
  text: string,
  findings: Finding[],
  listed: ListedLine[],
  used?: Set<ListedLine>,
): { found: Finding[]; listed: Listed[] };
export function gateFindingsUnder(
  top: string,
  lines?: ListedLine[],
): {
  found: Array<Finding & { path: string }>;
  listed: Array<Listed & { path: string }>;
  unused: ListedLine[];
  files: number;
};
/** Problems for allow entries that list a gate rule and match a path the download archive holds. */
export function gateEntriesInArchive(entries: AllowEntry[], archived: string[]): string[];
