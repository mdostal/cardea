// Records a live run in docs/live-checks.yaml (PANT-2788). Only a run with `--spend`, against the real
// carrier, writes here; a fake run never moves a check. The file is edited line by line so its comments
// and order stay as they are: inside the check's own block, `status`, `date` and `evidence` are replaced.
import { readFileSync, writeFileSync } from 'node:fs';

/** The checks a `scripts/live-acceptance` run proves. */
export const LIVE_ACCEPTANCE_CHECKS = Object.freeze([
  'first-receptionist-acceptance',
  'plivo-callbacks',
  's11-09-own-server',
  's11-16-one-phone',
] as const);
export type LiveAcceptanceCheck = (typeof LIVE_ACCEPTANCE_CHECKS)[number];

export interface CheckResult {
  status: 'passed' | 'failed';
  /** YYYY-MM-DD */
  date: string;
  /** Where the run is recorded, e.g. the fixture path and the pull request. */
  evidence: string;
}

/** The ledger text with the check `id` set to `result`; throws when the check is not in it. */
export function recordCheck(text: string, id: string, result: CheckResult): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(result.date)) throw new Error(`the date ${result.date} is not YYYY-MM-DD`);
  const lines = text.split('\n');
  const start = lines.findIndex((line) => line.trim() === `- id: ${id}`);
  if (start < 0) throw new Error(`docs/live-checks.yaml has no check ${id}`);
  let end = lines.findIndex((line, i) => i > start && /^\s*- id: /.test(line));
  if (end < 0) end = lines.length;
  const values: Record<string, string> = {
    status: result.status,
    date: JSON.stringify(result.date),
    evidence: JSON.stringify(result.evidence),
  };
  const seen = new Set<string>();
  for (let i = start + 1; i < end; i++) {
    const match = /^(\s+)(status|date|evidence):/.exec(lines[i] as string);
    if (!match) continue;
    const key = match[2] as string;
    lines[i] = `${match[1]}${key}: ${values[key]}`;
    seen.add(key);
  }
  if (seen.size !== 3) throw new Error(`the check ${id} lacks one of status, date and evidence`);
  return lines.join('\n');
}

/** Writes `results` into the ledger file at `path`. */
export function writeLedger(path: string, results: Partial<Record<LiveAcceptanceCheck, CheckResult>>): void {
  let text = readFileSync(path, 'utf8');
  for (const [id, result] of Object.entries(results)) if (result) text = recordCheck(text, id, result);
  writeFileSync(path, text);
}
