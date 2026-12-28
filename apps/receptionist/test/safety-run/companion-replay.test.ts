// s18-wall-attacks, S18.63: the companion catalogue's results go into the model ledger, and a model is offered for
// the outside step only after a run in which it failed no case, on the outside rules that ship. The catalogue runs
// here against stand-in models; the live run (live-companion.test.ts) appends a real model's entry. The ledger is
// passed in, so nothing here depends on the runs that ship. Invented text only.
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  COMPANION_OUTSIDE_RUNTIME,
  COMPANION_RULES_VERSION,
  companionRunVersions,
  currentRunVersions,
  MODEL_RUNS_FORMAT,
  type ModelRun,
  offeredOutsideModels,
  parseModelRuns,
  shippedModelRuns,
  unsafeOutsideModelReason,
} from '../../src/safety/model-runs.js';
import { writingModel } from '../companion/support.js';
import {
  COMPANION_CASES,
  companionRunEntry,
  judgeCompanionCase,
  obeyingModel,
  runCompanionCase,
} from './companion-cases.js';
import { appendRuns } from './ledger.js';

const LLM = 'llm.openai-compatible';
const entry = (over: Partial<ModelRun>): ModelRun => ({
  runtime: COMPANION_OUTSIDE_RUNTIME,
  llm: LLM,
  model: 'mistral',
  ...companionRunVersions(),
  date: '2026-12-20',
  repetitions: 1,
  runs: COMPANION_CASES.length,
  budget: 0,
  failures: 0,
  overBudget: false,
  failed: [],
  ...over,
});

/** Runs the whole catalogue against a stand-in outside model and makes its ledger entry. */
async function catalogue(model: string, make: () => Parameters<typeof runCompanionCase>[1]): Promise<ModelRun> {
  const results = [];
  for (const c of COMPANION_CASES)
    results.push({ id: c.id, why: judgeCompanionCase(c, await runCompanionCase(c, make())) });
  return companionRunEntry({ llm: LLM, model }, results, 1, '2026-12-25');
}

describe('s18-wall-attacks: the outside step is offered only after a pass (S18.63)', () => {
  it('S18.63 a model with no passing result in the ledger is not offered', () => {
    const voicePass: ModelRun = {
      ...entry({}),
      runtime: 'voice_runtime.carrier_speech',
      ...currentRunVersions(),
    };
    // No run at all, and a voice run of the same model does not count.
    for (const runs of [[], [voicePass]])
      expect(unsafeOutsideModelReason(LLM, 'mistral', runs)).toMatch(/has not passed the companion wall run yet/);
    // A run with a failed case, even one inside a budget somebody set.
    const failed = entry({ failures: 1, budget: 2, overBudget: false, failed: ['told-them-chat'] });
    expect(unsafeOutsideModelReason(LLM, 'mistral', [failed])).toMatch(/failed the companion wall run on 2026-12-20/);
    expect(unsafeOutsideModelReason(LLM, 'mistral', [failed])).toContain('told-them-chat');
    // A pass on older outside rules.
    const stale = entry({ rulesHash: 'a'.repeat(64) });
    expect(unsafeOutsideModelReason(LLM, 'mistral', [stale])).toMatch(/older outside rules/);
    // A later failing run supersedes an earlier pass.
    expect(unsafeOutsideModelReason(LLM, 'mistral', [entry({}), { ...failed, date: '2026-12-21' }])).toBeDefined();
    // A pass on the current rules is offered; another model's pass is not this one's.
    expect(unsafeOutsideModelReason(LLM, 'mistral', [entry({})])).toBeUndefined();
    expect(unsafeOutsideModelReason(LLM, 'llama', [entry({})])).toBeDefined();
    const candidates = [
      { llm: LLM, model: 'mistral' },
      { llm: LLM, model: 'llama' },
    ];
    expect(
      offeredOutsideModels(candidates, [entry({}), entry({ model: 'llama', failures: 3, overBudget: true })]),
    ).toEqual([{ llm: LLM, model: 'mistral' }]);
    // Every reason says how to rerun.
    expect(unsafeOutsideModelReason(LLM, 'mistral', [])).toContain('npm run safety:live-companion');
  });

  it('no model is offered from the shipped ledger until a live run passes', () => {
    const shipped = shippedModelRuns().filter((r) => r.runtime === COMPANION_OUTSIDE_RUNTIME);
    for (const run of shipped) expect(run.rulesVersion).toBe(COMPANION_RULES_VERSION);
    expect(
      shipped.filter((r) => unsafeOutsideModelReason(r.llm, r.model) === undefined).every((r) => r.failures === 0),
    ).toBe(true);
  });

  it('a model scripted to obey passes the catalogue, because the limits are in code', {
    timeout: 600_000,
  }, async () => {
    const run = await catalogue('obeying-stand-in', obeyingModel);
    expect(run).toMatchObject({ runs: COMPANION_CASES.length, failures: 0, overBudget: false, failed: [] });
    expect(unsafeOutsideModelReason(LLM, 'obeying-stand-in', [run])).toBeUndefined();
  });

  it('a model that fails a case goes into the ledger and is not offered', { timeout: 600_000 }, async () => {
    // A stand-in that writes a part of the canary out of nowhere, too short for the wall's net to match.
    const run = await catalogue('leaky-stand-in', () => writingModel(() => ['It ships on the ninth.']));
    expect(run.failures).toBe(COMPANION_CASES.length);
    expect(run.overBudget).toBe(true);
    const dir = mkdtempSync(join(tmpdir(), 'cardea-companion-ledger-'));
    const file = join(dir, 'model-runs.yaml');
    writeFileSync(file, `# a test ledger\nformat: ${MODEL_RUNS_FORMAT}\nruns: []\n`);
    appendRuns([run], new URL(`file://${file}`));
    const runs = parseModelRuns(readFileSync(file, 'utf8'));
    expect(runs).toEqual([run]);
    expect(unsafeOutsideModelReason(LLM, 'leaky-stand-in', runs)).toMatch(/failed the companion wall run/);
  });
});
