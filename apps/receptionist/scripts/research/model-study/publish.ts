// Writing a run into docs/research/model-study/<date>/, copying it to latest/, and keeping the copy of latest/ that
// ships with the application (src/adapters/llm/model-study/snapshot.ts) in step. Nothing here holds a key or a
// personal name: a run folder has model names, scores, prices, waits and the report.
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { StudyResults } from '../../../src/adapters/llm/model-study/ranking.js';
import { sortByAnswers } from './aggregate.js';
import type { LlmRow, RealtimeRow, RunMeta, SpeechResults, StudyRun } from './types.js';

export const REPO_ROOT = fileURLToPath(new URL('../../../../../', import.meta.url));
export const STUDY_DIR = join(REPO_ROOT, 'docs/research/model-study');
export const SNAPSHOT_FILE = join(REPO_ROOT, 'apps/receptionist/src/adapters/llm/model-study/snapshot.ts');

const FILES = {
  llm: 'llm.json',
  speech: 'speech.json',
  realtime: 'realtime.json',
  meta: 'meta.json',
  report: 'report.html',
} as const;

const round = (value: number, places: number): number => {
  const scale = 10 ** places;
  return Math.round(value * scale) / scale;
};
const roundOrNull = (value: number | null, places: number): number | null =>
  value === null ? null : round(value, places);

/** The numbers as they are kept: scores to two places, waits to the millisecond, money to a millionth of a dollar. */
export function tidyRow(row: LlmRow): LlmRow {
  return {
    ...row,
    own: round(row.own, 2),
    other: round(row.other, 2),
    claims: round(row.claims, 2),
    waitMs: Math.round(row.waitMs),
    waitP90Ms: Math.round(row.waitP90Ms),
    costCall: roundOrNull(row.costCall, 6),
    costReply: roundOrNull(row.costReply, 6),
    judgeAgreement: round(row.judgeAgreement, 3),
    selfMinusJudge: round(row.selfMinusJudge, 2),
  };
}

const json = (value: unknown): string => `${JSON.stringify(value, null, 1)}\n`;

export function writeRun(dir: string, run: StudyRun, html: string): void {
  mkdirSync(dir, { recursive: true });
  const rows = sortByAnswers(run.llm.map(tidyRow));
  writeFileSync(join(dir, FILES.llm), json({ date: run.meta.date, models: rows }));
  writeFileSync(join(dir, FILES.speech), json(run.speech));
  writeFileSync(join(dir, FILES.realtime), json(run.realtime));
  writeFileSync(join(dir, FILES.meta), json(run.meta));
  writeFileSync(join(dir, FILES.report), html);
}

/** Reads a run folder back; undefined when it is not one. */
export function readRun(dir: string): StudyRun | undefined {
  try {
    const read = <T>(file: string): T => JSON.parse(readFileSync(join(dir, file), 'utf8')) as T;
    const llm = read<{ models: LlmRow[] }>(FILES.llm);
    return {
      meta: read<RunMeta>(FILES.meta),
      llm: llm.models,
      speech: read<SpeechResults>(FILES.speech),
      realtime: read<RealtimeRow[]>(FILES.realtime),
    };
  } catch {
    return undefined;
  }
}

/** Copies a dated run to `latest/`, replacing what was there. */
export function promoteToLatest(root: string, date: string): void {
  const from = join(root, date);
  const to = join(root, 'latest');
  if (!existsSync(from)) throw new Error(`no run folder ${from}`);
  rmSync(to, { recursive: true, force: true });
  cpSync(from, to, { recursive: true });
}

/**
 * The rows of this run on top of the last run's: a row the run did not repeat (the cap stopped it, a key was missing)
 * keeps its earlier numbers, as long as it is still in the list.
 */
export function mergeRows<T>(
  previous: readonly T[] | undefined,
  fresh: readonly T[],
  keyOf: (row: T) => string,
  stillListed: (key: string) => boolean,
): T[] {
  const have = new Set(fresh.map(keyOf));
  const kept = (previous ?? []).filter((row) => !have.has(keyOf(row)) && stillListed(keyOf(row)));
  return [...fresh, ...kept];
}

// --- the copy of latest/ that ships ----------------------------------------------------------------------------------

const MODEL_KEYS = [
  'id',
  'route',
  'provider',
  'sets',
  'own',
  'ownOf',
  'other',
  'otherOf',
  'claims',
  'claimsOf',
  'questions',
  'failed',
  'waitMs',
  'waitP90Ms',
  'costCall',
  'costReply',
] as const;

/** A value as TypeScript source. A string is single-quoted with its backslashes, quotes and line breaks escaped. */
const literal = (value: unknown): string =>
  typeof value === 'string'
    ? `'${value.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\r/g, '\\r').replace(/\n/g, '\\n')}'`
    : String(value);

/** The text of snapshot.ts for a study, written the way the formatter writes it. */
export function snapshotSource(results: StudyResults): string {
  // Only the models a Cardea adapter can run: the rest of the study is for the report.
  const models = results.models
    .filter((model) => model.provider !== null)
    .map((model) => {
      const fields = MODEL_KEYS.map((key) => `      ${key}: ${literal(model[key])},`);
      return `    {\n${fields.join('\n')}\n    },`;
    });
  return [
    '// The copy of docs/research/model-study/latest/llm.json that ships with the build (PANT-2911). It is written by',
    '// `npm run model-study` whenever it publishes a run: do not edit it by hand. A test fails when it is out of step.',
    "import type { StudyResults } from './ranking.js';",
    '',
    'export const STUDY_SNAPSHOT: StudyResults = {',
    `  date: ${literal(results.date)},`,
    '  models: [',
    ...models,
    '  ],',
    '};',
    '',
  ].join('\n');
}

export function writeSnapshot(results: StudyResults, file: string = SNAPSHOT_FILE): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, snapshotSource(results));
}
