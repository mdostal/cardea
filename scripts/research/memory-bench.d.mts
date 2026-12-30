// Types for the test of the memory bench (scripts/research/memory-bench.mjs).
export declare const CALLERS_FILE: string;
export declare const MODULES: Readonly<Record<string, string>>;

export interface BenchQuestion {
  words: 'own' | 'other' | 'claim';
  kind: 'early' | 'changed' | 'detail' | 'claim';
  question: string;
  answer: string;
}
export interface BenchCaller {
  name: string;
  phone: string;
}
export interface BenchData {
  callers: BenchCaller[];
  date_moves_in: number;
  /** Weekly calls after the first two; 38 when left out. */
  weeks?: number;
  asked_about?: number[];
  long_calls: number[];
}
export declare function historyOf(
  data: BenchData,
  index: number,
  today?: Date,
): {
  phone: string;
  calls: { at: string; about: string; turns: { role: 'party' | 'assistant'; text: string }[] }[];
  questions: BenchQuestion[];
};
export interface BenchRow extends BenchQuestion {
  caller: number;
  said: string;
  right: boolean;
  given: boolean;
  /** Set when the model kept failing after retries: the question counts as wrong and costs 30 seconds. */
  failed?: string;
  ms: number;
}
export declare function runBench(opts: {
  modules: Record<string, unknown>;
  engine: object;
  z: object;
  data: BenchData;
  answers: string[];
  out: string;
  brain?: string;
  sets?: number;
  today?: Date;
  price?: number[];
  adapters?: readonly object[];
  log?(line: string): void;
}): Promise<{ rules: string; model: string | null; sets: { numbers: Record<string, unknown>; rows: BenchRow[] }[] }>;
