// PANT-2911: `npm run model-study -- --dry-run` lists the runs and a cost estimate and calls no one; the options are checked.
import { cpSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { main } from '../../../scripts/research/model-study/cli.js';
import { DEFAULT_LLM } from '../../../scripts/research/model-study/config.js';
import { buildPlan, estimateLlmUsd, renderPlan } from '../../../scripts/research/model-study/plan.js';

const fixture = new URL('../../fixtures/model-study/latest', import.meta.url).pathname;
let dir: string;
let out = '';
let err = '';

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'cardea-study-cli-'));
  out = '';
  err = '';
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
    out += String(chunk);
    return true;
  });
  vi.spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array) => {
    err += String(chunk);
    return true;
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  rmSync(dir, { recursive: true, force: true });
});

describe('the plan', () => {
  const catalog = [{ id: 'fixture/hear-a', pricing: { transcription_duration_cost_per_second: '0.0001' } }];

  it('lists every run with an estimate, cheapest language models first, and the keys it needs', () => {
    const plan = buildPlan({
      date: '2026-02-01',
      capUsd: 1000,
      sets: 1,
      llm: DEFAULT_LLM.slice(0, 3),
      stt: ['fixture/hear-a'],
      tts: [{ id: 'fixture/say-a' }],
      realtime: ['fixture/live-a'],
      catalog,
    });
    expect(plan.runs.map((run) => run.kind)).toEqual(['stt', 'tts', 'realtime', 'llm', 'llm', 'llm']);
    const llm = plan.runs.filter((run) => run.kind === 'llm').map((run) => run.estimateUsd);
    expect(llm).toEqual([...llm].sort((a, b) => a - b));
    expect(plan.keys).toContain('gateway');
    expect(plan.keys).toContain('anthropic');
    expect(plan.keys).toContain('google');
    expect(plan.overCap).toEqual([]);
    expect(plan.totalUsd).toBeCloseTo(
      plan.runs.reduce((sum, run) => sum + run.estimateUsd, 0),
      9,
    );
  });

  it('drops the dearest runs at the cap and says so', () => {
    const plan = buildPlan({
      date: '2026-02-01',
      capUsd: 0.5,
      sets: 1,
      llm: DEFAULT_LLM,
      stt: [],
      tts: [],
      realtime: [],
      catalog: [],
    });
    expect(plan.overCap.length).toBeGreaterThan(0);
    const text = renderPlan(plan);
    expect(text).toContain('over the cap: skipped');
    expect(text).toMatch(/would be skipped at the cap of \$0\.500/);
    expect(text).toContain('No provider was called and nothing was written.');
  });

  it('uses what the last run measured instead of a guess, and scales by the sets', () => {
    const entry = DEFAULT_LLM[0] ?? { id: 'x', route: 'google' as const };
    const guess = estimateLlmUsd(entry, 1, []);
    expect(estimateLlmUsd(entry, 3, [])).toBeCloseTo(guess * 3, 9);
    const measured = {
      costReply: 0.001,
      costCall: 0.012 + 0.002,
    } as Parameters<typeof estimateLlmUsd>[3];
    expect(estimateLlmUsd(entry, 1, [], measured)).not.toBeCloseTo(guess, 4);
  });

  it('runs only the kinds asked for', () => {
    const plan = buildPlan({
      date: '2026-02-01',
      capUsd: 100,
      sets: 1,
      llm: DEFAULT_LLM,
      stt: ['fixture/hear-a'],
      tts: [],
      realtime: [],
      catalog,
      only: ['stt'],
    });
    expect(plan.runs.map((run) => run.kind)).toEqual(['stt']);
  });
});

describe('npm run model-study', () => {
  it('--dry-run lists the runs and the estimate, calls no one and writes nothing', async () => {
    const fetchSpy = vi.fn(() => {
      throw new Error('a dry run must not call anyone');
    });
    vi.stubGlobal('fetch', fetchSpy);
    const code = await main(['--dry-run', '--out', dir, '--date', '2026-02-01', '--cap', '5'], {});
    expect(code).toBe(0);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(out).toContain('Model study: dry run.');
    expect(out).toContain('Language models (');
    expect(out).toContain('Transcribers (');
    expect(out).toContain('Voices (');
    expect(out).toContain('Realtime models (');
    expect(out).toContain('spend cap $5.00');
    expect(out).toMatch(/Estimated cost: \$[\d.]+ for \d+ runs/);
    expect(out).toContain('Keys a real run reads');
    expect(readdirSync(dir)).toEqual([]);
  });

  it('a dry run reads the last run in the folder for prices, and lists what it queued', async () => {
    cpSync(fixture, join(dir, 'latest'), { recursive: true });
    vi.stubGlobal('fetch', () => {
      throw new Error('no network');
    });
    expect(await main(['--dry-run', '--out', dir, '--only', 'llm', '--models', 'fixture-flash'], {})).toBe(0);
    expect(out).toContain('fixture-flash');
    expect(out).toContain('Queued by the last run as new models in a known family (1): fixture/next-flash');
    expect(readdirSync(dir)).toEqual(['latest']);
  });

  it('takes --add as a gateway id and refuses one that is not', async () => {
    vi.stubGlobal('fetch', () => {
      throw new Error('no network');
    });
    expect(await main(['--dry-run', '--out', dir, '--only', 'llm', '--add', 'newvendor/brand-new-1'], {})).toBe(0);
    expect(out).toContain('brand-new-1');
    out = '';
    expect(await main(['--dry-run', '--out', dir, '--add', 'no slash here'], {})).toBe(1);
    expect(err).toContain('--add takes a gateway id');
  });

  it('prints its help, and refuses options it does not know or cannot read', async () => {
    expect(await main(['--help'], {})).toBe(0);
    expect(out).toContain('Usage: npm run model-study');
    expect(out).toContain('--dry-run');
    expect(out).toContain('--cap');
    expect(await main(['--nonsense'], {})).toBe(2);
    expect(await main(['--cap', 'lots'], {})).toBe(2);
    expect(await main(['--only', 'llm,toast'], {})).toBe(2);
    expect(await main(['--date', 'yesterday'], {})).toBe(2);
    expect(await main(['--sets', '0'], {})).toBe(2);
  });
});
