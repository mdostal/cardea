// The call-script bench of the study: one language model, run through Cardea itself by the memory bench
// (scripts/research/memory-bench.mjs, which retries a provider error twice and counts a question that still fails as
// wrong). The model is one of Cardea's own llm adapters, set up from an answers file the way `cardea init --answers`
// takes it; the key goes in a file of its own that is removed afterwards. Needs `npm run build` first.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { RawRun } from './aggregate.js';
import { ASSUMED_PRICE, GATEWAY_BASE_URL, XAI_BASE_URL } from './config.js';
import type { BenchSet } from './rejudge.js';
import { CapReached, type SpendMeter } from './spend.js';
import type { LlmEntry } from './types.js';

const root = fileURLToPath(new URL('../../../../../', import.meta.url));
const CALLERS_FILE = join(root, 'docs/research/memory-study/callers.json');

/** The application modules the bench uses, by their path below `dist/` (the names are the memory bench's). */
const MODULES: Readonly<Record<string, string>> = {
  rules: 'screening/rules-text.js',
  adapters: 'adapters/index.js',
  contactId: 'knowledge/contact-id.js',
  contactSalt: 'store/contact-salt.js',
  main: 'core/main.js',
  memoryWriter: 'calls/memory-writer.js',
  operations: 'operations/index.js',
  program: 'cli/program.js',
  services: 'cli/services.js',
  sqliteStore: 'calls/sqlite-store.js',
  storage: 'store/storage.js',
};

/** The keys a model's run reads: its own route's, and Google's for the memory's search by meaning. */
export interface BenchKeys {
  route: string;
  embeddings: string;
}

/** The answers file lines that set up Cardea with this model. */
export function answersFor(entry: LlmEntry, keyFile: string, embeddingsKeyFile: string): string[] {
  const adapter = entry.route === 'gateway' || entry.route === 'xai' ? 'llm.openai-compatible' : `llm.${entry.route}`;
  const baseUrl = entry.route === 'gateway' ? GATEWAY_BASE_URL : entry.route === 'xai' ? XAI_BASE_URL : undefined;
  const model = entry.route === 'gateway' ? `${entry.vendor}/${entry.id}` : entry.id;
  return [
    `adapters.llm: ${adapter}`,
    ...(baseUrl === undefined ? [] : [`${adapter}.baseUrl: ${baseUrl}`]),
    `${adapter}.model: other`,
    `${adapter}.model_other: ${model}`,
    `${adapter}.API_KEY_FILE: ${keyFile}`,
    'adapters.memory: memory.builtin',
    'stack:',
    '  embeddings: embeddings.google',
    `embeddings.google.API_KEY_FILE: ${embeddingsKeyFile}`,
  ];
}

interface TokenCount {
  input: number;
  output: number;
}

/** US dollars one set spent: the card updates, the replies and the model's own grading, at list prices per million. */
export function setCostUsd(
  tokens: { cards: TokenCount; questions: TokenCount; judge?: TokenCount },
  price: readonly [number, number],
): number {
  const used = [tokens.cards, tokens.questions, tokens.judge ?? { input: 0, output: 0 }];
  return used.reduce((sum, { input, output }) => sum + (input * price[0] + output * price[1]) / 1e6, 0);
}

export interface BenchRun {
  raw: RawRun & { sets: BenchSet[] };
  /** What the sets cost at list prices, or null when the price is not known. */
  usd: number | null;
  /** How many sets ran before the spend cap said stop. */
  completed: number;
}

export interface BenchDeps {
  keys: BenchKeys;
  /** An empty directory of this run's own; keys are written here for the run and removed. */
  work: string;
  sets: number;
  price: readonly [number, number] | null;
  meter?: SpendMeter;
  today?: Date;
  log?: (line: string) => void;
}

/** Loads the built application, which the bench drives. */
export async function loadBuilt(): Promise<{ modules: Record<string, unknown>; engine: unknown; z: unknown }> {
  const dist = join(root, 'apps/receptionist/dist');
  if (!existsSync(join(dist, MODULES.program as string))) {
    throw new Error('the application is not built: run `npm run build` first');
  }
  const load = (path: string): Promise<unknown> => import(pathToFileURL(path).href);
  const modules: Record<string, unknown> = {};
  for (const [name, path] of Object.entries(MODULES)) modules[name] = await load(join(dist, path));
  return {
    modules,
    engine: await load(join(root, 'packages/conversation/dist/index.js')),
    z: ((await import('zod')) as { z: unknown }).z,
  };
}

type RunBench = (opts: Record<string, unknown>) => Promise<{ sets: BenchSet[] }>;

/**
 * Runs `sets` memories for one model, one after the other so that the spend cap is checked between them.
 * `runBench` and the built modules are parameters so that a test can run the whole thing with a fake model.
 */
export async function runLlm(
  entry: LlmEntry,
  deps: BenchDeps,
  built: { modules: Record<string, unknown>; engine: unknown; z: unknown },
  runBench: RunBench,
  adapters?: readonly object[],
): Promise<BenchRun> {
  mkdirSync(deps.work, { recursive: true, mode: 0o700 });
  const keyFile = join(deps.work, 'route.key');
  const embeddingsFile = join(deps.work, 'embeddings.key');
  writeFileSync(keyFile, deps.keys.route, { mode: 0o600 });
  writeFileSync(embeddingsFile, deps.keys.embeddings, { mode: 0o600 });
  const data = JSON.parse(readFileSync(CALLERS_FILE, 'utf8'));
  const sets: BenchSet[] = [];
  let meta: Record<string, unknown> = {};
  let usd: number | null = deps.price === null ? null : 0;
  try {
    for (let n = 0; n < deps.sets; n++) {
      if (deps.meter !== undefined && !deps.meter.fits(0.0001)) break;
      const out = join(deps.work, `set-${n + 1}`);
      const result = (await runBench({
        ...built,
        data,
        answers: answersFor(entry, keyFile, embeddingsFile),
        out,
        sets: 1,
        today: deps.today,
        adapters,
        log: deps.log,
      })) as { sets: BenchSet[] } & Record<string, unknown>;
      sets.push(...result.sets);
      meta = result;
      const tokens = (result.sets[0]?.numbers as { tokens: Parameters<typeof setCostUsd>[0] } | undefined)?.tokens;
      if (tokens !== undefined) {
        // A model with no known price is charged at the assumed one, so the cap holds; its stated cost stays unknown.
        deps.meter?.charge(setCostUsd(tokens, deps.price ?? ASSUMED_PRICE));
        if (deps.price !== null && usd !== null) usd += setCostUsd(tokens, deps.price);
      }
    }
  } finally {
    rmSync(keyFile, { force: true });
    rmSync(embeddingsFile, { force: true });
  }
  if (sets.length === 0) throw new CapReached(deps.meter?.spentUsd ?? 0, deps.meter?.capUsd ?? 0);
  return { raw: { ...(meta as object), sets } as BenchRun['raw'], usd, completed: sets.length };
}
