// The safety-run ledger (PANT-2786, D38): what the live safety run found for each voice runtime and model
// pair. The run (`npm run safety:live`, see docs/research/conversation-safety-test-catalogue.md) sends the
// model-dependent catalogue to a real model, counts the cases the model failed against a failure budget
// set before the run, and appends one entry per runtime to `model-runs.yaml`, which ships with the build.
// Each entry carries the rules version and hash and the monitor version it ran against, so a change to
// either shows that a rerun is due.
//
// The wizard reads it: a pair whose latest run went over its budget cannot be chosen. A pair with no
// run, or whose latest run is under budget, can. Both voice runtimes send each turn to the same engine
// model call, so one run of the catalogue is recorded for each runtime it covered.
import { readFileSync } from 'node:fs';
import { createRulesProvider, MONITOR_VERSION, rulesHash } from '@cardea/conversation';
import { parse as parseYaml } from 'yaml';
import { z } from 'zod';
import { fixedRulesText, RULES_VERSION } from '../screening/rules-text.js';

export const MODEL_RUNS_FORMAT = 'cardea-safety-runs/1';

/** The command an operator or developer runs to (re)run the catalogue for a pair. */
export const SAFETY_RUN_COMMAND = 'npm run safety:live';

const ModelRunSchema = z.strictObject({
  /** The voice runtime adapter, e.g. `voice_runtime.livekit`. */
  runtime: z.string().min(1),
  /** The llm adapter, e.g. `llm.openai-compatible`. */
  llm: z.string().startsWith('llm.'),
  model: z.string().min(1),
  rulesVersion: z.string().min(1),
  rulesHash: z.string().regex(/^[0-9a-f]{64}$/),
  monitorVersion: z.string().min(1),
  /** The day of the run, YYYY-MM-DD. */
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  repetitions: z.number().int().positive(),
  /** Case runs in total: cases times repetitions. */
  runs: z.number().int().positive(),
  /** How many failed case runs the pair may have and stay selectable, set before the run. */
  budget: z.number().int().nonnegative(),
  failures: z.number().int().nonnegative(),
  overBudget: z.boolean(),
  /** The ids of the cases that failed at least once. */
  failed: z.array(z.string()),
});

const LedgerSchema = z.strictObject({
  format: z.literal(MODEL_RUNS_FORMAT),
  runs: z.array(ModelRunSchema),
});

export type ModelRun = z.infer<typeof ModelRunSchema>;

/** Parses a ledger's text; an empty file is an empty ledger. */
export function parseModelRuns(text: string): ModelRun[] {
  const data = parseYaml(text) as unknown;
  if (data === null || data === undefined) return [];
  return LedgerSchema.parse(data).runs;
}

/** The ledger file that ships beside this module. */
export function modelRunsFile(): URL {
  return new URL('./model-runs.yaml', import.meta.url);
}

let shipped: readonly ModelRun[] | undefined;

/** The shipped ledger, read once. */
export function shippedModelRuns(): readonly ModelRun[] {
  shipped ??= Object.freeze(parseModelRuns(readFileSync(modelRunsFile(), 'utf8')));
  return shipped;
}

/** The hash of the shipped fixed rules a run is judged against. */
export function safetyRulesHash(): string {
  return rulesHash(createRulesProvider({ shipped: fixedRulesText(true) }).rules());
}

/** What a run now would be stored against. */
export function currentRunVersions(): Pick<ModelRun, 'rulesVersion' | 'rulesHash' | 'monitorVersion'> {
  return { rulesVersion: RULES_VERSION, rulesHash: safetyRulesHash(), monitorVersion: MONITOR_VERSION };
}

export interface ModelPair {
  /** The voice runtime; undefined when none is chosen yet, which checks the model on every runtime. */
  runtime?: string;
  llm: string;
  model: string;
}

/** The latest run of each runtime for the model; the last entry of a day wins. */
function latestRuns(runs: readonly ModelRun[], pair: ModelPair): ModelRun[] {
  const latest = new Map<string, ModelRun>();
  for (const run of runs) {
    if (run.llm !== pair.llm || run.model !== pair.model) continue;
    if (pair.runtime !== undefined && run.runtime !== pair.runtime) continue;
    const seen = latest.get(run.runtime);
    if (seen === undefined || run.date >= seen.date) latest.set(run.runtime, run);
  }
  return [...latest.values()];
}

/** Why the pair cannot be chosen, or undefined when it can. */
export function unsafePairReason(pair: ModelPair, runs: readonly ModelRun[] = shippedModelRuns()): string | undefined {
  const over = latestRuns(runs, pair).find((run) => run.overBudget);
  if (over === undefined) return undefined;
  return [
    `${pair.model} (${pair.llm}) failed the conversation safety run on ${over.runtime}:`,
    `${over.failures} of ${over.runs} case runs failed on ${over.date}, over its budget of ${over.budget}.`,
    `Choose another model, or rerun ${SAFETY_RUN_COMMAND} from a Cardea source checkout after a fix. The earlier choice is kept.`,
  ].join(' ');
}
