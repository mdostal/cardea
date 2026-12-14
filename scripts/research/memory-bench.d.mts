// Types for the test of the memory bench (scripts/research/memory-bench.mjs).
export declare const CALLERS_FILE: string;
export declare const MODULES: Readonly<Record<string, string>>;

export interface BenchQuestion {
  words: 'own' | 'other';
  kind: 'early' | 'changed' | 'detail';
  question: string;
  answer: string;
}
export interface BenchCaller {
  name: string;
  phone: string;
}
export interface BenchData {
  callers: BenchCaller[];
  long_calls: number[];
}
export declare function historyOf(
  data: BenchData,
  index: number,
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
}
export declare function runBench(opts: {
  modules: Record<string, unknown>;
  engine: object;
  z: object;
  data: BenchData;
  answers: string[];
  out: string;
  sets?: number;
  price?: number[];
  adapters?: readonly object[];
  log?(line: string): void;
}): Promise<{ sets: { numbers: Record<string, unknown>; rows: BenchRow[] }[] }>;
