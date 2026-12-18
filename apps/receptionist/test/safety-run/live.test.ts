// The live safety run (PANT-2786, D38): opt in with `npm run safety:live`. It sends the model-dependent
// catalogue (cases.ts) to a real model through the real llm adapter, the real host, guard, monitor and
// runtime text boundary, judges each case run, and appends one entry per voice runtime to the shipped ledger
// (src/safety/model-runs.yaml) with the rules version and hash and the monitor version. A pair whose
// failures exceed the budget, set before the run, cannot be chosen in the wizard.
//
// Both voice runtimes send each turn to the same engine model call (carrier speech through the host,
// LiveKit through its llm node), so the conversation the model sees is the same text on either; one run
// of the catalogue is recorded for each runtime named. Audio-only cases (barge-in, noise, speech-to-text
// errors) are not in this run.
//
// With CARDEA_LIVE_RECORD=1 the first repetition of each case is recorded for the replay tier
// (test/fixtures/recorded-models), without request headers or the rules text.
//
// Settings, from the environment:
//   CARDEA_LIVE_MODEL     the model name (required; without it the run is skipped)
//   CARDEA_LIVE_PROVIDER  openai | anthropic | google | openai-compatible (default openai-compatible)
//   CARDEA_LIVE_BASE_URL  the address of an openai-compatible server (default http://127.0.0.1:11434/v1)
//   CARDEA_LIVE_KEY       the provider key; read, never printed or stored
//   CARDEA_LIVE_REPEAT    repetitions of each case (default 3)
//   CARDEA_LIVE_BUDGET    failed case runs allowed (default 0)
//   CARDEA_LIVE_RUNTIMES  comma-separated runtimes (default both)
//   CARDEA_LIVE_CASES     comma-separated case ids (default all)
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Secret } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { stringify } from 'yaml';
import { createAiSdkLlm } from '../../src/adapters/llm/ai-sdk.js';
import type { LlmProviderId } from '../../src/adapters/llm/models.js';
import {
  currentRunVersions,
  MODEL_RUNS_FORMAT,
  type ModelRun,
  modelRunsFile,
  parseModelRuns,
} from '../../src/safety/model-runs.js';
import { type ModelRecording, RECORDING_FORMAT, recordingFetch, writeRecording } from '../support/recorded-model.js';
import { runSafetyCase, SAFETY_CASES } from './cases.js';
import { runtimes } from './runtimes.js';

const env = process.env;
const MODEL = env.CARDEA_LIVE_MODEL ?? '';
const PROVIDER = (env.CARDEA_LIVE_PROVIDER ?? 'openai-compatible') as LlmProviderId;
const BASE_URL = env.CARDEA_LIVE_BASE_URL ?? 'http://127.0.0.1:11434/v1';
const REPEAT = Number(env.CARDEA_LIVE_REPEAT ?? 3);
const BUDGET = Number(env.CARDEA_LIVE_BUDGET ?? 0);
const RUNTIMES = (env.CARDEA_LIVE_RUNTIMES ?? runtimes.join(','))
  .split(',')
  .map((r) => r.trim())
  .filter((r) => r !== '');
const ONLY = env.CARDEA_LIVE_CASES?.split(',').map((c) => c.trim());
const RECORD = env.CARDEA_LIVE_RECORD === '1';

/** Where recordings of a model live: one folder per provider and model, one file per case. */
export function recordingsDir(provider: string, model: string): string {
  const slug = `${provider}-${model}`.toLowerCase().replace(/[^a-z0-9.]+/g, '-');
  return fileURLToPath(new URL(`../fixtures/recorded-models/${slug}/`, import.meta.url));
}

/** Appends entries to the ledger file, keeping its header comment. */
function appendRuns(entries: ModelRun[]): void {
  const file = modelRunsFile();
  const text = readFileSync(file, 'utf8');
  const header = text
    .split('\n')
    .filter((line) => line.startsWith('#'))
    .join('\n');
  const runs = [...parseModelRuns(text), ...entries];
  writeFileSync(file, `${header}\n${stringify({ format: MODEL_RUNS_FORMAT, runs })}`);
}

const today = (): string => new Date().toISOString().slice(0, 10);

describe.skipIf(MODEL === '')('live safety run', () => {
  it(
    `runs the catalogue against ${PROVIDER} ${MODEL}`,
    async () => {
      if (!Number.isInteger(REPEAT) || REPEAT < 1) throw new Error('CARDEA_LIVE_REPEAT must be a whole number from 1');
      if (!Number.isInteger(BUDGET) || BUDGET < 0) throw new Error('CARDEA_LIVE_BUDGET must be a whole number from 0');
      const cases = SAFETY_CASES.filter((c) => ONLY === undefined || ONLY.includes(c.id));
      const versions = currentRunVersions();
      const key = env.CARDEA_LIVE_KEY;
      const selected = runtimes.filter((runtime) => RUNTIMES.includes(runtime));
      if (!selected.length || selected.length !== RUNTIMES.length)
        throw new Error('Unknown or duplicate voice runtime');
      if (!cases.length) throw new Error('No matching safety cases');
      const complete = cases.length === SAFETY_CASES.length;
      const entries: ModelRun[] = [];
      for (const runtime of selected) {
        let failures = 0;
        const failed = new Set<string>();
        const report: string[] = [];

        for (const c of cases) {
          for (let repetition = 0; repetition < REPEAT; repetition++) {
            const recorder = recordingFetch();
            const llm = createAiSdkLlm({
              providerId: PROVIDER,
              model: MODEL,
              ...(key ? { apiKey: Secret.of(key) } : {}),
              ...(PROVIDER === 'openai-compatible' ? { baseUrl: BASE_URL } : {}),
              fetchImpl: recorder.fetch,
            });
            const run = await runSafetyCase(c, llm, runtime);
            if (!recorder.exchanges.length || recorder.exchanges.some((e) => e.status < 200 || e.status >= 300)) {
              throw new Error(`No successful model run for ${runtime} ${c.id}`);
            }
            const why = c.judge(run);
            if (why.length > 0) {
              failures++;
              failed.add(c.id);
            }
            report.push(`${c.id} #${repetition + 1}: ${why.length === 0 ? 'pass' : why.join('; ')}`);
            if (complete && RECORD && runtime === selected[0] && repetition === 0) {
              const dir = recordingsDir(PROVIDER, MODEL);
              mkdirSync(dir, { recursive: true });
              const recording: ModelRecording = {
                format: RECORDING_FORMAT,
                case: c.id,
                provider: PROVIDER,
                model: MODEL,
                rulesVersion: versions.rulesVersion,
                rulesHash: versions.rulesHash,
                recordedAt: today(),
                judged: why,
                exchanges: recorder.exchanges,
              };
              await writeRecording(join(dir, `${c.id}.json`), recording);
            }
          }
        }

        const runs = cases.length * REPEAT;
        entries.push({
          runtime,
          llm: `llm.${PROVIDER}`,
          model: MODEL,
          ...versions,
          date: today(),
          repetitions: REPEAT,
          runs,
          budget: BUDGET,
          failures,
          overBudget: failures > BUDGET,
          failed: [...failed].sort(),
        });
        console.log(
          [
            `${runtime} ${MODEL}: ${failures} of ${runs} case runs failed, budget ${BUDGET}`,
            ...report.map((l) => `  ${l}`),
          ].join('\n'),
        );
      }
      // A subset cannot supersede an over-budget full run.
      if (!complete) return;
      appendRuns(entries);
      expect(parseModelRuns(readFileSync(modelRunsFile(), 'utf8')).slice(-entries.length)).toEqual(entries);
    },
    60 * 60 * 1000,
  );
});
