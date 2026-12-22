// The shipped safety-run ledger, appended to by the opt-in live runs (`safety:live`, `safety:live-gemini`).
import { readFileSync, writeFileSync } from 'node:fs';
import { stringify } from 'yaml';
import { MODEL_RUNS_FORMAT, type ModelRun, modelRunsFile, parseModelRuns } from '../../src/safety/model-runs.js';

/** Appends entries to the ledger file, keeping its header comment. */
export function appendRuns(entries: ModelRun[], file = modelRunsFile()): void {
  const text = readFileSync(file, 'utf8');
  const header = text
    .split('\n')
    .filter((line) => line.startsWith('#'))
    .join('\n');
  const runs = [...parseModelRuns(text), ...entries];
  writeFileSync(file, `${header}\n${stringify({ format: MODEL_RUNS_FORMAT, runs })}`);
}
