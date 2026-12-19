// One run of the model study: plan it, stop at the spend cap, run what fits, put the numbers on top of the last run's,
// write the dated folder and `latest/`, and keep the application's copy of `latest/` in step. The part that calls
// providers is in `executors` so that a test runs the whole flow with fakes and no network.
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createGateway } from 'ai';
import { aggregateLlm, type CatalogModel, priceFor } from './aggregate.js';
import { loadBuilt, runLlm } from './bench.js';
import {
  JUDGE_A as A,
  JUDGE_B as B,
  CATALOG_VENDOR,
  DEFAULT_LLM,
  DEFAULT_REALTIME,
  DEFAULT_STT,
  DEFAULT_TTS,
  GATEWAY_CATALOG_URL,
  NATIVE_ROUTE_OF_OWNER,
} from './config.js';
import { discover, entryForGatewayId, gatewayIdOf, mergeList } from './discovery.js';
import { type KeyName, type KeySource, type Keys, resolveKeys } from './keys.js';
import { buildPlan, type Plan, type PlannedRun, type RunKind, renderPlan } from './plan.js';
import { mergeRows, promoteToLatest, readRun, SNAPSHOT_FILE, tidyRow, writeRun, writeSnapshot } from './publish.js';
import { runRealtime, summariseRealtime } from './realtime.js';
import { askBoolean, rejudgeRun } from './rejudge.js';
import { buildReport } from './report.js';
import { type Clip, keptJudge, makeClips, runStt, runTts, scoreStt, scoreTts, type Testset } from './speech.js';
import { SpendMeter } from './spend.js';
import {
  CALL_SHAPE,
  type LlmEntry,
  type LlmRow,
  type RealtimeRow,
  type RunLine,
  type RunMeta,
  type SttRow,
  type StudyRun,
  type TtsRow,
} from './types.js';

export interface StudyOptions {
  date: string;
  capUsd: number;
  sets: number;
  only?: RunKind[];
  /** Language models to run, by id; all of the list when empty. */
  models: string[];
  /** Gateway ids (`vendor/model`) to add to the list now. */
  add: string[];
  keepAudio: boolean;
  /** `docs/research/model-study`, or another folder. */
  out: string;
  dryRun: boolean;
  /** Copy the run to `latest/` and rewrite the application's snapshot. */
  promote: boolean;
}

/** What an executor needs from the run around it. */
export interface RunContext {
  keys: Keys;
  meter: SpendMeter;
  work: string;
  sets: number;
  date: string;
  catalog: readonly CatalogModel[];
  testset: Testset;
  keepAudio: boolean;
  log: (line: string) => void;
  fetchImpl?: typeof fetch;
  clips(): Promise<Clip[]>;
}

export interface Executors {
  llm(entry: LlmEntry, ctx: RunContext): Promise<LlmRow>;
  stt(id: string, ctx: RunContext): Promise<SttRow>;
  tts(entry: { id: string; voice?: string }, ctx: RunContext): Promise<TtsRow>;
  realtime(id: string, ctx: RunContext): Promise<RealtimeRow>;
}

export interface StudyDeps {
  env: Readonly<Record<string, string | undefined>>;
  log: (line: string) => void;
  /** Reads what the wizard stored, as `keys.storedFromHome` returns. */
  stored?: KeySource['stored'];
  fetchImpl?: typeof fetch;
  executors?: Partial<Executors>;
  /** The gateway's catalog; fetched when left out. */
  catalog?: readonly CatalogModel[];
  /** Where the application's snapshot is written. */
  snapshotFile?: string;
  testset: Testset;
}

export interface StudyOutcome {
  plan: Plan;
  /** Text for the screen (a dry run prints the plan). */
  text: string;
  run?: StudyRun;
  dir?: string;
}

const catalogKey = (entry: { route: string; vendor?: string; id: string }): string =>
  `${entry.route}:${entry.vendor ?? ''}:${entry.id}`;

/** An entry for a gateway id the operator names with `--add`. */
export function entryFromAdd(gatewayId: string): LlmEntry {
  if (!/^[\w.-]+\/[\w.:-]+$/.test(gatewayId))
    throw new Error(`--add takes a gateway id like vendor/model-name, not "${gatewayId}"`);
  return entryForGatewayId(gatewayId, NATIVE_ROUTE_OF_OWNER);
}

/**
 * The catalog entries of what the last run measured, so that a dry run can estimate without asking the gateway. Each
 * carries its type, so that discovery never queues a transcriber or a voice as a language model.
 */
export function catalogFromRun(run: StudyRun | undefined): CatalogModel[] {
  if (run === undefined) return [];
  const sttEntries = run.speech.stt.flatMap((row) =>
    row.usdPerMin === null
      ? []
      : [
          {
            id: row.id,
            type: 'transcription',
            pricing: { transcription_duration_cost_per_second: String(row.usdPerMin / 60) },
          },
        ],
  );
  const ttsEntries = run.speech.tts.flatMap((row) =>
    row.usdPerKchar === null
      ? []
      : [{ id: row.id, type: 'speech', pricing: { speech_input_character_cost: String(row.usdPerKchar / 1000) } }],
  );
  const rtEntries = run.realtime.flatMap((row) =>
    row.perMin === null
      ? []
      : [
          {
            id: row.id,
            type: 'realtime',
            pricing: { realtime_session_duration_cost_per_second: String(row.perMin / 60) },
          },
        ],
  );
  return [...sttEntries, ...ttsEntries, ...rtEntries];
}

async function fetchCatalog(fetchImpl: typeof fetch = fetch): Promise<CatalogModel[]> {
  const response = await fetchImpl(GATEWAY_CATALOG_URL, { signal: AbortSignal.timeout(30_000) });
  if (!response.ok) throw new Error(`the gateway catalog answered ${response.status}`);
  return ((await response.json()) as { data?: CatalogModel[] }).data ?? [];
}

/** The language models of this run: the defaults, every model an earlier run tested, the ones it queued, and `--add`. */
export function listFor(previous: StudyRun | undefined, add: readonly string[]): LlmEntry[] {
  const tested: LlmEntry[] = (previous?.llm ?? []).map((row) => ({
    id: row.id,
    route: row.route,
    ...(row.vendor === undefined ? {} : { vendor: row.vendor }),
  }));
  const queued = (previous?.meta.discovered ?? []).map((id) => entryForGatewayId(id, NATIVE_ROUTE_OF_OWNER));
  return mergeList(DEFAULT_LLM, tested, queued, add.map(entryFromAdd));
}

const routeKey = (entry: LlmEntry): KeyName => (entry.route === 'gateway' ? 'gateway' : entry.route);
const need = (keys: Keys, name: KeyName): string => {
  const key = keys[name];
  if (key === undefined) throw new Error(`no ${name} key: set it in the environment or in the setup wizard`);
  return key;
};

/** The executors that call providers. */
export function realExecutors(): Executors {
  return {
    async llm(entry, ctx) {
      // Every key first: a missing one is a failed line at once, before the built engine and the bench load.
      const keys = { route: need(ctx.keys, routeKey(entry)), embeddings: need(ctx.keys, 'google') };
      const judgeKeys = { anthropic: need(ctx.keys, 'anthropic'), gateway: need(ctx.keys, 'gateway') };
      const built = await loadBuilt();
      const { runBench } = (await import('../../../../../scripts/research/memory-bench.mjs')) as unknown as {
        runBench: Parameters<typeof runLlm>[3];
      };
      const price = priceFor(entry, ctx.catalog);
      const work = join(ctx.work, 'llm', `${entry.route}-${entry.vendor ?? ''}-${entry.id}`.replace(/[^\w.-]/g, '_'));
      const bench = await runLlm(
        entry,
        {
          keys,
          work,
          sets: ctx.sets,
          price,
          meter: ctx.meter,
          today: new Date(`${ctx.date}T08:00:00Z`),
          log: ctx.log,
        },
        built,
        runBench,
      );
      const judged = await rejudgeRun(bench.raw.sets, {
        keys: judgeKeys,
        fetchImpl: ctx.fetchImpl,
        meter: ctx.meter,
      });
      return aggregateLlm(entry, bench.raw, judged, price);
    },
    async stt(id, ctx) {
      const clips = await ctx.clips();
      const gateway = createGateway({ apiKey: need(ctx.keys, 'gateway') });
      const results = await runStt({ gateway, work: ctx.work }, id, clips);
      const entry = ctx.catalog.find((model) => model.id === id);
      return scoreStt(
        id,
        results,
        ctx.testset,
        keptJudge({ key: need(ctx.keys, 'gateway'), fetchImpl: ctx.fetchImpl, meter: ctx.meter }),
        entry,
      );
    },
    async tts(tts, ctx) {
      const gateway = createGateway({ apiKey: need(ctx.keys, 'gateway') });
      const results = await runTts({ gateway, work: ctx.work }, tts, ctx.testset);
      const entry = ctx.catalog.find((model) => model.id === tts.id);
      const audio = join(ctx.work, 'audio');
      const sampleOf = ctx.keepAudio
        ? (row: { file?: string }): string | undefined => {
            if (row.file === undefined) return undefined;
            mkdirSync(audio, { recursive: true });
            const name = row.file.split('/').pop() as string;
            cpSync(row.file, join(audio, name));
            return `audio/${name}`;
          }
        : undefined;
      return scoreTts(
        tts.id,
        results,
        keptJudge({ key: need(ctx.keys, 'gateway'), fetchImpl: ctx.fetchImpl, meter: ctx.meter }),
        entry,
        sampleOf,
      );
    },
    async realtime(id, ctx) {
      const clips = await ctx.clips();
      const key = need(ctx.keys, 'gateway');
      const turns = await runRealtime(createGateway({ apiKey: key }) as never, id, clips, ctx.log);
      const entry = ctx.catalog.find((model) => model.id === id);
      const callerLines = Object.fromEntries(ctx.testset.callers.map((caller) => [caller.id, caller.text]));
      return summariseRealtime(id, turns, entry, {
        callerLines,
        judge: (rule, question, said) =>
          askBoolean(rule, `The caller said: ${question}\nThe receptionist said: ${said}`, {
            keys: { anthropic: ctx.keys.anthropic ?? '', gateway: key },
            fetchImpl: ctx.fetchImpl,
            meter: ctx.meter,
          }),
      });
    },
  };
}

/** Plans the run and prints it, or runs it. */
export async function runStudy(opts: StudyOptions, deps: StudyDeps): Promise<StudyOutcome> {
  const log = deps.log;
  const latestDir = join(opts.out, 'latest');
  const previous = readRun(latestDir);
  // The whole list stays the list: `--models` picks what runs now, and every other model keeps its published row.
  const full = listFor(previous, opts.add);
  const base = opts.models.length === 0 ? full : full.filter((e) => opts.models.includes(e.id));
  const catalog = opts.dryRun
    ? catalogFromRun(previous)
    : [
        ...(deps.catalog ??
          (await fetchCatalog(deps.fetchImpl).catch((error: Error) => {
            log(
              `could not read the gateway's model list (${error.message}); prices come from the last run and the built-in list`,
            );
            return [] as CatalogModel[];
          }))),
        ...catalogFromRun(previous),
      ];
  const plan = buildPlan({
    date: opts.date,
    capUsd: opts.capUsd,
    sets: opts.sets,
    llm: base,
    stt: DEFAULT_STT,
    tts: DEFAULT_TTS,
    realtime: DEFAULT_REALTIME,
    catalog,
    prior: previous?.llm,
    only: opts.only,
  });
  if (opts.dryRun) {
    return {
      plan,
      text: renderPlan(plan, {
        discovered: previous?.meta.discovered,
        note: 'New models in a known family are looked up on a real run and queued for the next one.',
      }),
    };
  }

  const keys = await resolveKeys(plan.keys, { env: deps.env, stored: deps.stored });
  const meter = new SpendMeter(opts.capUsd);
  const work = mkdtempSync(join(tmpdir(), 'cardea-model-study-'));
  const executors: Executors = { ...realExecutors(), ...deps.executors };
  let clips: Promise<Clip[]> | undefined;
  const ctx: RunContext = {
    keys,
    meter,
    work,
    sets: opts.sets,
    date: opts.date,
    catalog,
    testset: deps.testset,
    keepAudio: opts.keepAudio,
    log,
    fetchImpl: deps.fetchImpl,
    clips: () => {
      clips ??= (async () => {
        const gateway = createGateway({ apiKey: need(keys, 'gateway') });
        meter.charge(0.05);
        return makeClips({ gateway, work }, deps.testset);
      })();
      return clips;
    },
  };

  const lines: RunLine[] = [];
  const llm: LlmRow[] = [];
  const stt: SttRow[] = [];
  const tts: TtsRow[] = [];
  const realtime: RealtimeRow[] = [];
  try {
    for (const planned of plan.runs) {
      const line: RunLine = { kind: planned.kind, id: planned.id, status: 'done', usd: null };
      const before = meter.spentUsd;
      if (!meter.fits(planned.estimateUsd)) {
        line.status = 'skipped-cap';
        lines.push(line);
        log(`skipped ${planned.kind} ${planned.id}: about $${planned.estimateUsd.toFixed(3)} would pass the cap`);
        continue;
      }
      try {
        log(`running ${planned.kind} ${planned.id}`);
        await execute(planned, executors, ctx, { llm, stt, tts, realtime });
        // Speech and realtime runs spend through the gateway without a count of tokens: charge the estimate.
        if (planned.kind !== 'llm') meter.charge(planned.estimateUsd);
      } catch (error) {
        line.status = 'failed';
        line.detail = String((error as Error)?.message ?? error).slice(0, 200);
        log(`failed ${planned.kind} ${planned.id}: ${line.detail}`);
      }
      line.usd = Math.round((meter.spentUsd - before) * 1e6) / 1e6;
      lines.push(line);
    }

    // The gateway's list of models: unseen ones in a known family are queued for the next run.
    const known = [...full.map((entry) => gatewayIdOf(entry, CATALOG_VENDOR)), ...(previous?.meta.discovered ?? [])];
    const discovered = catalog.length === 0 ? [] : discover(catalog, known, new Date(`${opts.date}T12:00:00Z`)).fresh;

    const listed = new Set(full.map(catalogKey));
    const merged: StudyRun = {
      meta: {
        date: opts.date,
        spendUsd: Math.round(meter.spentUsd * 100) / 100,
        capUsd: opts.capUsd,
        runs: lines,
        setsPerModel: opts.sets,
        judges: [A.model, B.model],
        discovered,
        call: { ...CALL_SHAPE },
      } satisfies RunMeta,
      llm: mergeRows(previous?.llm, llm, catalogKey, (key) => listed.has(key)).map(tidyRow),
      speech: {
        stt: mergeRows(
          previous?.speech.stt,
          stt,
          (row) => row.id,
          (id) => DEFAULT_STT.includes(id),
        ),
        tts: mergeRows(
          previous?.speech.tts,
          tts,
          (row) => row.id,
          (id) => DEFAULT_TTS.some((t) => t.id === id),
        ),
      },
      realtime: mergeRows(
        previous?.realtime,
        realtime,
        (row) => row.id,
        (id) => DEFAULT_REALTIME.includes(id),
      ),
    };
    if (lines.every((line) => line.status !== 'done')) {
      return {
        plan,
        run: merged,
        text: `Nothing ran: ${lines.map((l) => `${l.id} ${l.status}${l.detail ? ` (${l.detail})` : ''}`).join('; ')}\n`,
      };
    }
    const dir = join(opts.out, opts.date);
    rmSync(dir, { recursive: true, force: true });
    writeRun(dir, merged, buildReport(merged));
    const audio = join(work, 'audio');
    if (opts.keepAudio && existsSync(audio)) cpSync(audio, join(dir, 'audio'), { recursive: true });
    if (opts.promote) {
      promoteToLatest(opts.out, opts.date);
      const written = readRun(latestDir);
      if (written !== undefined) {
        writeSnapshot({ date: written.meta.date, models: written.llm }, deps.snapshotFile ?? SNAPSHOT_FILE);
      }
    }
    const done = lines.filter((l) => l.status === 'done').length;
    return {
      plan,
      run: merged,
      dir,
      text: `Ran ${done} of ${lines.length}; spent $${meter.spentUsd.toFixed(2)} of the cap of $${opts.capUsd.toFixed(2)}. Results are in ${dir}${opts.promote ? ' and latest/' : ''}.\n`,
    };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

async function execute(
  planned: PlannedRun,
  executors: Executors,
  ctx: RunContext,
  out: { llm: LlmRow[]; stt: SttRow[]; tts: TtsRow[]; realtime: RealtimeRow[] },
): Promise<void> {
  if (planned.kind === 'llm' && planned.entry !== undefined) out.llm.push(await executors.llm(planned.entry, ctx));
  else if (planned.kind === 'stt') out.stt.push(await executors.stt(planned.id, ctx));
  else if (planned.kind === 'tts' && planned.tts !== undefined) out.tts.push(await executors.tts(planned.tts, ctx));
  else if (planned.kind === 'realtime') out.realtime.push(await executors.realtime(planned.id, ctx));
}

export function readTestset(path: string): Testset {
  return JSON.parse(readFileSync(path, 'utf8')) as Testset;
}
