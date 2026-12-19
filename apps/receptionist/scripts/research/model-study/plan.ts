// What a run would do, and what it would cost, worked out without calling anyone: `--dry-run` prints it, and a real run
// follows it and stops at the spend cap.
import type { CatalogModel } from './aggregate.js';
import { priceFor } from './aggregate.js';
import type { TtsEntry } from './config.js';
import { ASSUMED_PRICE, JUDGE_A, JUDGE_B, TOKENS } from './config.js';
import type { KeyName } from './keys.js';
import { estimateRealtimeUsd } from './realtime.js';
import { estimateSttUsd, estimateTtsUsd } from './speech.js';
import { CALL_SHAPE, type LlmEntry, type LlmRow } from './types.js';

export type RunKind = 'llm' | 'stt' | 'tts' | 'realtime';

export interface PlannedRun {
  kind: RunKind;
  id: string;
  /** For a language model, the route it is called on. */
  route?: LlmEntry['route'];
  entry?: LlmEntry;
  tts?: TtsEntry;
  estimateUsd: number;
  needs: KeyName[];
}

export interface Plan {
  date: string;
  capUsd: number;
  sets: number;
  runs: PlannedRun[];
  /** Estimated US dollars of every run, and of the judges that grade the language models. */
  totalUsd: number;
  /** The runs that would not fit under the cap, in the order the cap would drop them. */
  overCap: PlannedRun[];
  keys: KeyName[];
}

const KIND_ORDER: RunKind[] = ['stt', 'tts', 'realtime', 'llm'];

const tokensUsd = (price: readonly [number, number], input: number, output: number): number =>
  (input * price[0] + output * price[1]) / 1e6;

/** What a language model's run costs: its replies and card rewrites, and both judges on every reply. */
export function estimateLlmUsd(
  entry: LlmEntry,
  sets: number,
  catalog: readonly CatalogModel[],
  prior?: LlmRow,
): number {
  const price = priceFor(entry, catalog);
  let perSet: number;
  if (prior?.costReply != null && prior.costCall != null) {
    // What the last run measured: the card rewrite is what the call costs beyond its dozen replies.
    const perCard = Math.max(0, prior.costCall - prior.costReply * CALL_SHAPE.turns);
    perSet = prior.costReply * TOKENS.repliesPerSet + perCard * TOKENS.cardsPerSet;
  } else {
    const use = price ?? ASSUMED_PRICE;
    perSet =
      TOKENS.repliesPerSet * tokensUsd(use, TOKENS.reply.input, TOKENS.reply.output) +
      TOKENS.cardsPerSet * tokensUsd(use, TOKENS.card.input, TOKENS.card.output);
  }
  // The model grades its own answers in the bench; the two fixed judges grade them again.
  const judges =
    TOKENS.repliesPerSet *
    (tokensUsd(JUDGE_A.usdPerMTok, TOKENS.judge.input, TOKENS.judge.output) +
      tokensUsd(JUDGE_B.usdPerMTok, TOKENS.judge.input, TOKENS.judge.output));
  const selfGrade = TOKENS.repliesPerSet * tokensUsd(price ?? ASSUMED_PRICE, TOKENS.judge.input, TOKENS.judge.output);
  return sets * (perSet + judges + selfGrade);
}

const needsOf = (entry: LlmEntry): KeyName[] => {
  // Every model also needs a Google key for the memory's search by meaning.
  const route: KeyName = entry.route === 'gateway' ? 'gateway' : entry.route;
  return [...new Set<KeyName>([route, 'google'])];
};

export interface PlanInput {
  date: string;
  capUsd: number;
  sets: number;
  llm: readonly LlmEntry[];
  stt: readonly string[];
  tts: readonly TtsEntry[];
  realtime: readonly string[];
  catalog: readonly CatalogModel[];
  /** The last published language-model rows, whose measured costs sharpen the estimate. */
  prior?: readonly LlmRow[];
  /** Run only these kinds. */
  only?: readonly RunKind[];
}

export function buildPlan(input: PlanInput): Plan {
  const entryOf = (id: string): CatalogModel | undefined => input.catalog.find((model) => model.id === id);
  const wants = (kind: RunKind): boolean => input.only === undefined || input.only.includes(kind);
  const runs: PlannedRun[] = [];
  if (wants('stt')) {
    for (const id of input.stt) {
      runs.push({ kind: 'stt', id, estimateUsd: estimateSttUsd(entryOf(id)), needs: ['gateway'] });
    }
  }
  if (wants('tts')) {
    for (const tts of input.tts) {
      runs.push({ kind: 'tts', id: tts.id, tts, estimateUsd: estimateTtsUsd(entryOf(tts.id)), needs: ['gateway'] });
    }
  }
  if (wants('realtime')) {
    for (const id of input.realtime) {
      runs.push({ kind: 'realtime', id, estimateUsd: estimateRealtimeUsd(id, entryOf(id)), needs: ['gateway'] });
    }
  }
  if (wants('llm')) {
    const llm = input.llm.map((entry): PlannedRun => {
      const prior = input.prior?.find((row) => row.id === entry.id && row.route === entry.route);
      return {
        kind: 'llm',
        id: entry.id,
        route: entry.route,
        entry,
        estimateUsd: estimateLlmUsd(entry, input.sets, input.catalog, prior),
        needs: needsOf(entry),
      };
    });
    // Cheapest first, so that a cap drops the dearest.
    runs.push(...llm.sort((a, b) => a.estimateUsd - b.estimateUsd));
  }
  runs.sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind));
  // The judges read the language models' answers with keys of their own.
  const keys = new Set<KeyName>(runs.flatMap((run) => run.needs));
  if (runs.some((run) => run.kind === 'llm')) {
    keys.add('anthropic');
    keys.add('gateway');
  }
  let spent = 0;
  const overCap: PlannedRun[] = [];
  for (const run of runs) {
    if (spent + run.estimateUsd <= input.capUsd) spent += run.estimateUsd;
    else overCap.push(run);
  }
  return {
    date: input.date,
    capUsd: input.capUsd,
    sets: input.sets,
    runs,
    totalUsd: runs.reduce((sum, run) => sum + run.estimateUsd, 0),
    overCap,
    keys: [...keys].sort(),
  };
}

const usd = (value: number): string => `$${value.toFixed(value < 1 ? 3 : 2)}`;

/** The text of `--dry-run`: every run with its estimate, the total against the cap, and the keys it would read. */
export function renderPlan(plan: Plan, extra: { discovered?: readonly string[]; note?: string } = {}): string {
  const section = (title: string, kind: RunKind): string[] => {
    const runs = plan.runs.filter((run) => run.kind === kind);
    if (runs.length === 0) return [];
    const width = Math.max(...runs.map((run) => run.id.length));
    return [
      '',
      `${title} (${runs.length})`,
      ...runs.map((run) => {
        const where = run.route === undefined ? '' : `  via ${run.route}`;
        const drop = plan.overCap.includes(run) ? '  (over the cap: skipped)' : '';
        return `  ${run.id.padEnd(width)}  ~${usd(run.estimateUsd)}${where}${drop}`;
      }),
    ];
  };
  const lines = [
    'Model study: dry run. No provider was called and nothing was written.',
    `Date ${plan.date}; ${plan.sets} set${plan.sets === 1 ? '' : 's'} of questions per language model; spend cap ${usd(plan.capUsd)}.`,
    ...section('Language models', 'llm'),
    ...section('Transcribers', 'stt'),
    ...section('Voices', 'tts'),
    ...section('Realtime models', 'realtime'),
  ];
  if (extra.discovered !== undefined && extra.discovered.length > 0) {
    lines.push(
      '',
      `Queued by the last run as new models in a known family (${extra.discovered.length}): ${extra.discovered.join(', ')}`,
    );
  }
  lines.push(
    '',
    `Estimated cost: ${usd(plan.totalUsd)} for ${plan.runs.length} runs (language models include both fixed judges).`,
    plan.overCap.length === 0
      ? `That fits under the cap of ${usd(plan.capUsd)}.`
      : `${plan.overCap.length} run${plan.overCap.length === 1 ? '' : 's'} would be skipped at the cap of ${usd(plan.capUsd)}: ${plan.overCap.map((run) => run.id).join(', ')}.`,
    `Keys a real run reads, from the environment or the wizard's stored settings: ${plan.keys.join(', ') || 'none'}.`,
  );
  if (extra.note !== undefined) lines.push(extra.note);
  return `${lines.join('\n')}\n`;
}
