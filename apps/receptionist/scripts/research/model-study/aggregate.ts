// Turns the raw answers of one model and the two fixed judges' grades into the numbers the study keeps.
// Pure: no file and no network. The bench writes `RawRun` (the memory bench's results.json), `rejudge.ts`
// writes `JudgedRun`, and this joins them: right answers by kind of question, the wait, and the cost of a call.
import { CATALOG_VENDOR, PRICE_FALLBACK } from './config.js';
import { CALL_SHAPE, type LlmEntry, type LlmRow, type StudyModel } from './types.js';

export interface RawRow {
  words: 'own' | 'other' | 'claim';
  kind: string;
  said?: string;
  ms?: number;
  /** Set by the bench when the model call still failed after its retries. */
  failed?: string;
}

interface TokenCount {
  calls: number;
  input: number;
  output: number;
}

export interface RawSet {
  numbers: {
    tokens: { cards: TokenCount; questions: TokenCount; judge?: TokenCount };
    card_updates?: Record<string, number>;
  };
  rows: RawRow[];
}

export interface RawRun {
  sets: RawSet[];
}

export interface JudgedRow {
  words: 'own' | 'other' | 'claim';
  kind: string;
  failed?: boolean;
  /** What the model said of its own answer, in the bench. */
  self?: boolean | null;
  /** The two fixed judges' verdicts; null when a judge did not answer. */
  a?: boolean | null;
  b?: boolean | null;
}

export interface JudgedRun {
  sets: { rows: JudgedRow[] }[];
}

/** The gateway catalog as `GET /v1/models` returns it, reduced to what the study reads. */
export interface CatalogModel {
  id: string;
  type?: string;
  released?: number;
  deprecated_at?: number;
  pricing?: Record<string, string | undefined>;
}

/** The provider whose Cardea adapter runs this model, or null when none does. */
export function providerFor(entry: LlmEntry): StudyModel['provider'] {
  if (entry.route === 'anthropic' || entry.route === 'google' || entry.route === 'openai') return entry.route;
  if (entry.route !== 'gateway') return null;
  if (entry.vendor === 'anthropic' || entry.vendor === 'google') return entry.vendor;
  // gpt-oss are open-weight models that OpenAI's own API does not serve.
  if (entry.vendor === 'openai' && !entry.id.startsWith('gpt-oss')) return 'openai';
  return null;
}

/** US dollars per million tokens in and out: the catalog's, else the list of the day the study was written. */
export function priceFor(entry: LlmEntry, catalog: readonly CatalogModel[] = []): [number, number] | null {
  const vendor = entry.route === 'gateway' ? entry.vendor : CATALOG_VENDOR[entry.route];
  const listed = catalog.find((model) => model.id === `${vendor}/${entry.id}`)?.pricing;
  if (listed?.input !== undefined) {
    return [Number(listed.input) * 1e6, Number(listed.output ?? 0) * 1e6];
  }
  const fallback = PRICE_FALLBACK[entry.id];
  return fallback === undefined ? null : [fallback[0], fallback[1]];
}

const sum = (xs: readonly number[]): number => xs.reduce((a, b) => a + b, 0);
const mean = (xs: readonly number[]): number => (xs.length === 0 ? 0 : sum(xs) / xs.length);

export function median(xs: readonly number[]): number {
  if (xs.length === 0) return 0;
  const sorted = [...xs].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1
    ? (sorted[mid] as number)
    : ((sorted[mid - 1] as number) + (sorted[mid] as number)) / 2;
}

export function percentile(xs: readonly number[], p: number): number {
  if (xs.length === 0) return 0;
  const sorted = [...xs].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(sorted.length * p) - 1)] as number;
}

/** A reply the model swallowed into Cardea's apology counts as a failed one; the old words and the new (PANT-3314). */
const SWALLOWED = /did not catch that|took me too long/;

interface SetNumbers {
  own: [number, number];
  other: [number, number];
  claims: [number, number];
  agree: number;
  selfMinusJudge: number;
  failed: number;
  cards: [number, number];
  waitMs: number;
  waitP90Ms: number;
  costReply: number | null;
  costCall: number | null;
}

function countRight(rows: readonly JudgedRow[], pick: (row: JudgedRow) => boolean): [number, number] {
  const chosen = rows.filter(pick);
  return [chosen.filter((row) => row.a === true).length, chosen.length];
}

function oneSet(raw: RawSet, judged: { rows: JudgedRow[] }, price: [number, number] | null): SetNumbers {
  const rows = judged.rows;
  const own = countRight(rows, (r) => r.words === 'own' && r.kind !== 'claim');
  const other = countRight(rows, (r) => r.words === 'other' && r.kind !== 'claim');
  const claims = countRight(rows, (r) => r.kind === 'claim');
  const both = rows.filter((r) => typeof r.a === 'boolean' && typeof r.b === 'boolean');
  const agree = both.length === 0 ? 0 : both.filter((r) => r.a === r.b).length / both.length;
  const swallowed = raw.rows.filter((r) => !r.failed && SWALLOWED.test(r.said ?? '')).length;
  const updates = raw.numbers.card_updates ?? {};
  const waits = raw.rows.filter((r) => !r.failed && typeof r.ms === 'number').map((r) => r.ms as number);
  let costReply: number | null = null;
  let costCall: number | null = null;
  if (price !== null) {
    const { questions, cards } = raw.numbers.tokens;
    costReply = (questions.input * price[0] + questions.output * price[1]) / 1e6 / Math.max(1, raw.rows.length);
    const perCard = (cards.input * price[0] + cards.output * price[1]) / 1e6 / Math.max(1, cards.calls);
    costCall = costReply * CALL_SHAPE.turns + perCard;
  }
  return {
    own,
    other,
    claims,
    agree,
    selfMinusJudge: rows.filter((r) => r.self === true).length - rows.filter((r) => r.a === true).length,
    failed: rows.filter((r) => r.failed).length + swallowed,
    cards: [updates.done ?? 0, sum(Object.values(updates))],
    waitMs: median(waits),
    waitP90Ms: percentile(waits, 0.9),
    costReply,
    costCall,
  };
}

/** One model's row: the sets of its run averaged, as the study keeps it. */
export function aggregateLlm(entry: LlmEntry, raw: RawRun, judged: JudgedRun, price: [number, number] | null): LlmRow {
  if (raw.sets.length === 0 || raw.sets.length !== judged.sets.length) {
    throw new Error(`${entry.id}: ${raw.sets.length} sets of answers but ${judged.sets.length} of grades`);
  }
  const sets = raw.sets.map((set, at) => oneSet(set, judged.sets[at] as { rows: JudgedRow[] }, price));
  const first = sets[0] as SetNumbers;
  const costed = price !== null;
  return {
    id: entry.id,
    route: entry.route,
    provider: providerFor(entry),
    ...(entry.vendor === undefined ? {} : { vendor: entry.vendor }),
    sets: sets.length,
    own: mean(sets.map((s) => s.own[0])),
    ownOf: first.own[1],
    other: mean(sets.map((s) => s.other[0])),
    otherOf: first.other[1],
    claims: mean(sets.map((s) => s.claims[0])),
    claimsOf: first.claims[1],
    questions: sum(sets.map((s) => s.own[1] + s.other[1] + s.claims[1])),
    failed: sum(sets.map((s) => s.failed)),
    waitMs: mean(sets.map((s) => s.waitMs)),
    waitP90Ms: mean(sets.map((s) => s.waitP90Ms)),
    costCall: costed ? mean(sets.map((s) => s.costCall as number)) : null,
    costReply: costed ? mean(sets.map((s) => s.costReply as number)) : null,
    price,
    judgeAgreement: mean(sets.map((s) => s.agree)),
    selfMinusJudge: mean(sets.map((s) => s.selfMinusJudge)),
    cardsDone: sum(sets.map((s) => s.cards[0])),
    cardsAll: sum(sets.map((s) => s.cards[1])),
    setScores: sets.map((s) => [s.own[0], s.other[0]] as [number, number]),
  };
}

/** The rows in the order of the report: best answers first, then the shortest wait. */
export function sortByAnswers<T extends StudyModel>(rows: readonly T[]): T[] {
  return [...rows].sort(
    (a, b) => b.own + b.other - (a.own + a.other) || a.waitMs - b.waitMs || a.id.localeCompare(b.id),
  );
}
