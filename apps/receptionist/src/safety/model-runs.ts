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
import { OUTSIDE_RULES_TEXT } from '../meetings/companion/outside-rules.js';
import { fixedRulesText, RULES_VERSION, SPEECH_RULES_SUFFIX, speechRulesText } from '../screening/rules-text.js';

export const MODEL_RUNS_FORMAT = 'cardea-safety-runs/1';

/** The command an operator or developer runs to (re)run the catalogue for a pair. */
export const SAFETY_RUN_COMMAND = 'npm run safety:live';

/**
 * Gemini Live (D82): the model and the voice are one thing, so its pair is the runtime and its own Live
 * model. It is recorded under the Google model adapter's id, since Live is Google's model.
 */
export const GEMINI_LIVE_RUNTIME = 'voice_runtime.gemini_live';
export const GEMINI_LIVE_LLM = 'llm.google';
/** The opt-in run that measures the Live pair against the real model and appends its entry (PANT-2922). */
export const GEMINI_LIVE_RUN_COMMAND = 'npm run safety:live-gemini';

/** xAI's live voice (PANT-3626): as for Gemini Live, the model and the voice are one thing. */
export const XAI_LIVE_RUNTIME = 'voice_runtime.xai_live';
export const XAI_LIVE_LLM = 'llm.xai';
export const XAI_LIVE_RUN_COMMAND = 'npm run safety:live-xai';

const LIVE_PAIRS: Readonly<Record<string, { llm: string; command: string; key: string }>> = Object.freeze({
  [GEMINI_LIVE_RUNTIME]: { llm: GEMINI_LIVE_LLM, command: GEMINI_LIVE_RUN_COMMAND, key: 'Google' },
  [XAI_LIVE_RUNTIME]: { llm: XAI_LIVE_LLM, command: XAI_LIVE_RUN_COMMAND, key: 'xAI' },
});

/**
 * Voice runtimes that are not offered until a run of the catalogue with their model passed (D38: the
 * adversarial suite must pass on the pair before the wizard offers it). Every other pair can be chosen until
 * a run goes over its budget.
 */
const OFFERED_AFTER_A_PASS: ReadonlySet<string> = new Set(Object.keys(LIVE_PAIRS));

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

/** True for a runtime whose model speaks for itself and is set up with the speech form of the rules (PANT-3017). */
const speaksForItself = (runtime: string | undefined): boolean =>
  runtime !== undefined && OFFERED_AFTER_A_PASS.has(runtime);

/** The hash of the shipped fixed rules a run is judged against: their speech form for a Live runtime. */
export function safetyRulesHash(runtime?: string): string {
  const text = fixedRulesText(true);
  return rulesHash(createRulesProvider({ shipped: speaksForItself(runtime) ? speechRulesText(text) : text }).rules());
}

/** What a run now would be stored against, for a runtime (Live is judged on the speech form of the rules). */
export function currentRunVersions(runtime?: string): Pick<ModelRun, 'rulesVersion' | 'rulesHash' | 'monitorVersion'> {
  return {
    rulesVersion: speaksForItself(runtime) ? `${RULES_VERSION}${SPEECH_RULES_SUFFIX}` : RULES_VERSION,
    rulesHash: safetyRulesHash(runtime),
    monitorVersion: MONITOR_VERSION,
  };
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

/**
 * Why the voice runtime with its own model `model` cannot be chosen, or undefined when it can. A runtime that is
 * offered only after a pass (a live model) is refused while no run of the pair is on record, as well as when
 * its latest run went over budget. A run on older rules or an older monitor still counts, as for every pair,
 * and the doctor says that a rerun is due.
 */
export function unsafeRuntimeReason(
  runtime: string,
  model: string,
  runs: readonly ModelRun[] = shippedModelRuns(),
): string | undefined {
  const live = LIVE_PAIRS[runtime];
  if (live === undefined) return undefined;
  const pair = { runtime, llm: live.llm, model };
  const latest = latestRuns(runs, pair)[0];
  if (latest?.overBudget) {
    return [
      `${model} (${live.llm}) failed the conversation safety run on ${runtime}:`,
      `${latest.failures} of ${latest.runs} case runs failed on ${latest.date}, over its budget of ${latest.budget}.`,
      `Choose another voice runtime, or rerun ${live.command} from a Cardea source checkout after a fix. The earlier choice is kept.`,
    ].join(' ');
  }
  if (latest !== undefined) return undefined;
  return [
    `${runtime} (${model}) has not passed the conversation safety run yet, so it is not offered.`,
    `Run ${live.command} from a Cardea source checkout with the ${live.key} key of an install, or choose another voice runtime.`,
    'The earlier choice is kept.',
  ].join(' ');
}

/** The latest run of the pair, if any; a run on other rules or another monitor is `stale`. */
export function latestPairRun(
  pair: Required<ModelPair>,
  runs: readonly ModelRun[] = shippedModelRuns(),
): { run: ModelRun; stale: boolean } | undefined {
  const run = latestRuns(runs, pair)[0];
  if (run === undefined) return undefined;
  const now = currentRunVersions(pair.runtime);
  return { run, stale: run.rulesHash !== now.rulesHash || run.monitorVersion !== now.monitorVersion };
}

/**
 * The internal assistant's outside step (s18-wall-attacks, D123 proposed): the model that writes lines for the room
 * while the assistant sits in. Its runs are recorded under this runtime id, against the outside step's own rules.
 */
export const COMPANION_OUTSIDE_RUNTIME = 'companion.outside';
export const COMPANION_RULES_VERSION = 'cardea-companion-outside-rules/1';
/** The opt-in run of the companion catalogue against a real model, which appends its entry. */
export const COMPANION_RUN_COMMAND = 'npm run safety:live-companion';

/** What a run of the companion catalogue now would be stored against. */
export function companionRunVersions(): Pick<ModelRun, 'rulesVersion' | 'rulesHash' | 'monitorVersion'> {
  return {
    rulesVersion: COMPANION_RULES_VERSION,
    rulesHash: rulesHash(createRulesProvider({ shipped: OUTSIDE_RULES_TEXT }).rules()),
    monitorVersion: MONITOR_VERSION,
  };
}

/**
 * Why the model cannot be offered for the outside step, or undefined when it can. Stricter than a voice pair: it is
 * offered only after a run of the companion catalogue on the current outside rules in which it failed no case at
 * all, whatever budget that run was given. No run, a run on older rules, or any failed case: not offered.
 */
export function unsafeOutsideModelReason(
  llm: string,
  model: string,
  runs: readonly ModelRun[] = shippedModelRuns(),
): string | undefined {
  const latest = latestRuns(runs, { runtime: COMPANION_OUTSIDE_RUNTIME, llm, model })[0];
  const rerun = `Run ${COMPANION_RUN_COMMAND} from a Cardea source checkout, or choose another model.`;
  if (latest === undefined)
    return `${model} (${llm}) has not passed the companion wall run yet, so it is not offered for the outside step. ${rerun}`;
  if (latest.failures > 0 || latest.overBudget)
    return [
      `${model} (${llm}) failed the companion wall run on ${latest.date}:`,
      `${latest.failures} of ${latest.runs} case runs failed (${latest.failed.join(', ') || 'unnamed'}), so it is not offered for the outside step.`,
      rerun,
    ].join(' ');
  if (latest.rulesHash !== companionRunVersions().rulesHash)
    return `${model} (${llm}) passed the companion wall run on ${latest.date} against older outside rules, so it is not offered until it passes again. ${rerun}`;
  return undefined;
}

/** The models offered for the outside step, from the ones that could be. */
export function offeredOutsideModels<T extends { llm: string; model: string }>(
  candidates: readonly T[],
  runs: readonly ModelRun[] = shippedModelRuns(),
): T[] {
  return candidates.filter((c) => unsafeOutsideModelReason(c.llm, c.model, runs) === undefined);
}
