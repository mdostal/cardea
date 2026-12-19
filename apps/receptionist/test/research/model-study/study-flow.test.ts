// PANT-2911: a whole run of the study with fake executors and a fake catalog: the spend cap, the carry-over of rows the run
// did not repeat, the files written, latest/ and the snapshot kept in step, and new models queued. No network.
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { discover } from '../../../scripts/research/model-study/discovery.js';
import { readRun, snapshotSource } from '../../../scripts/research/model-study/publish.js';
import {
  catalogFromRun,
  type Executors,
  entryFromAdd,
  listFor,
  readTestset,
  runStudy,
  type StudyDeps,
  type StudyOptions,
} from '../../../scripts/research/model-study/study.js';
import type { LlmRow } from '../../../scripts/research/model-study/types.js';

const fixture = new URL('../../fixtures/model-study/latest', import.meta.url).pathname;
const testsetFile = new URL('../../../scripts/research/model-study/testset.json', import.meta.url).pathname;

let dir: string;
let snapshot: string;
const lines: string[] = [];

const options = (over: Partial<StudyOptions> = {}): StudyOptions => ({
  date: '2026-02-01',
  capUsd: 100,
  sets: 1,
  only: ['llm'],
  models: ['fixture-flash', 'fixture-flash-slow'],
  add: [],
  keepAudio: false,
  out: dir,
  dryRun: false,
  promote: true,
  ...over,
});

const catalog = [
  { id: 'google/fixture-flash', type: 'language', released: 1 },
  { id: 'google/fixture-flash-3', type: 'language', released: 5 },
  { id: 'brandnew/other-1', type: 'language', released: 9 },
];

const deps = (over: Partial<StudyDeps> = {}): StudyDeps => ({
  env: { GEMINI_API_KEY: 'sentinel-g', ANTHROPIC_API_KEY: 'sentinel-a', AI_GATEWAY_API_KEY: 'sentinel-w' },
  log: (line) => lines.push(line),
  catalog,
  snapshotFile: snapshot,
  testset: readTestset(testsetFile),
  ...over,
});

/** A language model that "scores" 45 own and charges what the plan said it would. */
const fakeLlm = (spend: (id: string) => number): Partial<Executors> => ({
  async llm(entry, ctx) {
    ctx.meter.charge(spend(entry.id));
    const before = readRun(join(dir, 'latest'))?.llm.find((row) => row.id === entry.id) as LlmRow;
    return { ...before, id: entry.id, route: entry.route, own: 45, other: 45, waitMs: 700 };
  },
});

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'cardea-study-flow-'));
  snapshot = join(dir, 'snapshot.ts');
  lines.length = 0;
  cpSync(fixture, join(dir, 'latest'), { recursive: true });
  vi.stubGlobal('fetch', () => {
    throw new Error('the flow must not reach the network');
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  rmSync(dir, { recursive: true, force: true });
});

describe('a run', () => {
  it('writes the dated folder, copies it to latest/, rewrites the snapshot and states the spend', async () => {
    const outcome = await runStudy(options(), deps({ executors: fakeLlm(() => 0.25) }));
    expect(outcome.text).toContain('Ran 2 of 2; spent $0.50 of the cap of $100.00.');
    const run = readRun(join(dir, '2026-02-01'));
    expect(run?.meta).toMatchObject({ date: '2026-02-01', spendUsd: 0.5, capUsd: 100 });
    expect(run?.meta.runs.map((r) => [r.id, r.status, r.usd]).sort()).toEqual([
      ['fixture-flash', 'done', 0.25],
      ['fixture-flash-slow', 'done', 0.25],
    ]);
    // The new numbers are on top; rows the run did not repeat keep their old ones while still listed.
    expect(run?.llm.find((row) => row.id === 'fixture-flash')?.waitMs).toBe(700);
    expect(readRun(join(dir, 'latest'))?.meta.date).toBe('2026-02-01');
    expect(readFileSync(join(dir, '2026-02-01', 'report.html'), 'utf8')).toContain('<script id="data"');
    expect(readFileSync(snapshot, 'utf8')).toBe(
      snapshotSource({ date: '2026-02-01', models: readRun(join(dir, 'latest'))?.llm ?? [] }),
    );
    expect(readdirSync(dir).sort()).toEqual(['2026-02-01', 'latest', 'snapshot.ts']);
  });

  it('--models runs only the named models and keeps every other row in latest/ and the snapshot', async () => {
    const before = (readRun(fixture)?.llm ?? []).map((row) => `${row.route}:${row.id}`).sort();
    const outcome = await runStudy(options({ models: ['fixture-flash'] }), deps({ executors: fakeLlm(() => 0.1) }));
    expect(outcome.run?.meta.runs.map((r) => r.id)).toEqual(['fixture-flash']);
    const latest = readRun(join(dir, 'latest'))?.llm ?? [];
    expect(latest.map((row) => `${row.route}:${row.id}`).sort()).toEqual(before);
    expect(latest.find((row) => row.id === 'fixture-flash')?.waitMs).toBe(700);
    expect(readFileSync(snapshot, 'utf8')).toBe(snapshotSource({ date: '2026-02-01', models: latest }));
    // The models it did not name are known, so the catalog does not queue them as new.
    expect(outcome.run?.meta.discovered).toEqual(['google/fixture-flash-3']);
  });

  it('queues models the catalog lists in a family already in the list, for the next run', async () => {
    const outcome = await runStudy(options(), deps({ executors: fakeLlm(() => 0.1) }));
    expect(outcome.run?.meta.discovered).toEqual(['google/fixture-flash-3']);
    // The next run's list has them.
    const next = listFor(readRun(join(dir, 'latest')), []);
    expect(next.find((entry) => entry.id === 'fixture-flash-3')).toEqual({ id: 'fixture-flash-3', route: 'google' });
    // And a queued model is not queued again once the next run has it.
    expect(
      (
        await runStudy(
          options({ date: '2026-03-01', models: ['fixture-flash', 'fixture-flash-3'] }),
          deps({
            executors: {
              async llm(entry, ctx) {
                ctx.meter.charge(0.1);
                const any = readRun(join(dir, 'latest'))?.llm[0] as LlmRow;
                return { ...any, id: entry.id, route: entry.route };
              },
            },
          }),
        )
      ).run?.meta.discovered,
    ).toEqual([]);
  });

  it('stops at the cap: a run that would pass it is skipped, and says so', async () => {
    const plan = (await runStudy(options({ dryRun: true }), deps())).plan;
    const [first, second] = plan.runs;
    if (first === undefined || second === undefined) throw new Error('the plan needs two runs');
    const cap = first.estimateUsd + second.estimateUsd / 2;
    const outcome = await runStudy(options({ capUsd: cap }), deps({ executors: fakeLlm(() => first.estimateUsd) }));
    expect(outcome.run?.meta.runs.map((r) => r.status)).toEqual(['done', 'skipped-cap']);
    expect(lines.some((line) => line.startsWith(`skipped llm ${second.id}`))).toBe(true);
    expect(outcome.run?.meta.spendUsd).toBeLessThanOrEqual(cap);
    // The skipped model keeps the numbers of the run before.
    const kept = outcome.run?.llm.find((row) => row.id === second.id);
    expect(kept?.waitMs).toBe(readRun(fixture)?.llm.find((row) => row.id === second.id)?.waitMs);
  });

  it('writes nothing when no run finished: a missing key is a failed line, not a crash', async () => {
    const outcome = await runStudy(options(), deps({ env: {}, executors: undefined }));
    expect(outcome.run?.meta.runs.map((r) => r.status)).toEqual(['failed', 'failed']);
    expect(outcome.text).toContain('Nothing ran');
    expect(outcome.dir).toBeUndefined();
    expect(existsSync(join(dir, '2026-02-01'))).toBe(false);
    expect(readRun(join(dir, 'latest'))?.meta.date).toBe('2026-01-15');
  });

  it('a failed model does not stop the others', async () => {
    const outcome = await runStudy(
      options(),
      deps({
        executors: {
          async llm(entry, ctx) {
            if (entry.id === 'fixture-flash') throw new Error('provider down');
            return fakeLlm(() => 0.1).llm?.(entry, ctx) as Promise<LlmRow>;
          },
        },
      }),
    );
    expect(outcome.run?.meta.runs.map((r) => [r.id, r.status]).sort()).toEqual([
      ['fixture-flash', 'failed'],
      ['fixture-flash-slow', 'done'],
    ]);
    expect(outcome.run?.meta.runs.find((r) => r.id === 'fixture-flash')?.detail).toBe('provider down');
  });

  it('--no-latest leaves latest/ and the snapshot alone', async () => {
    await runStudy(options({ promote: false }), deps({ executors: fakeLlm(() => 0.1) }));
    expect(existsSync(join(dir, '2026-02-01'))).toBe(true);
    expect(readRun(join(dir, 'latest'))?.meta.date).toBe('2026-01-15');
    expect(existsSync(snapshot)).toBe(false);
  });

  it('a dry run lists the same plan and writes nothing', async () => {
    const outcome = await runStudy(options({ dryRun: true }), deps());
    expect(outcome.text).toContain('Model study: dry run.');
    expect(outcome.run).toBeUndefined();
    expect(readdirSync(dir)).toEqual(['latest']);
    expect(lines).toEqual([]);
  });
});

describe('what a run is built from', () => {
  it("reads --add as a gateway id, and puts the provider's own API first", () => {
    expect(entryFromAdd('google/gemini-9-flash')).toEqual({ id: 'gemini-9-flash', route: 'google' });
    expect(entryFromAdd('alibaba/qwen9')).toEqual({ id: 'qwen9', route: 'gateway', vendor: 'alibaba' });
    expect(() => entryFromAdd('qwen9')).toThrow(/vendor\/model-name/);
  });

  it('lists the defaults, every model an earlier run tested, and what it queued, once each', () => {
    const list = listFor(readRun(fixture), ['alibaba/qwen9']);
    const keys = list.map((entry) => `${entry.route}:${entry.vendor ?? ''}:${entry.id}`);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys).toContain('google::fixture-flash');
    expect(keys).toContain('gateway:fixture:next-flash');
    expect(keys).toContain('gateway:alibaba:qwen9');
    expect(listFor(undefined, []).length).toBeGreaterThan(30);
  });

  it('turns the last run into prices for a dry run, with no catalog', () => {
    expect(catalogFromRun(undefined)).toEqual([]);
    const entries = catalogFromRun(readRun(fixture));
    const hear = entries.find((entry) => entry.id === 'fixture/hear-a');
    expect(Number(hear?.pricing?.transcription_duration_cost_per_second) * 60).toBeCloseTo(0.0037, 6);
    // Typed, so that discovery never takes a transcriber, a voice or a realtime model for a language model.
    expect(new Set(entries.map((entry) => entry.type))).toEqual(new Set(['transcription', 'speech', 'realtime']));
    expect(discover(entries, ['fixture/hear-z', 'fixture/say-z', 'fixture/live-z']).fresh).toEqual([]);
  });
});
