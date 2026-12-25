// Types for the test of the persona simulation (scripts/research/persona-sim/run.mjs).
export interface PersonaCard {
  id: string;
  who: string;
  front_end: 'browser' | 'terminal' | 'answers-file';
  tech: number;
  wants: string;
  reach: string;
  models: string;
  runs_on: string;
  calendar: string;
  privacy: string;
  patience: string;
  reads: string;
  language: string;
  quirk: string;
  brand: string;
}
export interface Note {
  step: string;
  kind: string;
  severity: 'blocker' | 'slowed' | 'minor';
  text: string;
}
export interface RunStep {
  step: string;
  title: string;
  given: string[];
  notes: Note[];
}
export interface PersonaRun {
  id: string;
  front_end: string;
  model: string;
  calls: number;
  tokens: number;
  steps: RunStep[];
  refused: { step: string; try: number; problems: string[] }[];
  stuck: { step: string; problems: string[] }[];
  ended?: string;
  final?: { create: boolean; expected_order: string[]; missing: string; confident: number };
}
export interface Finding {
  id: string;
  label: string;
  area: string;
  count: number;
  blockers: number;
  severity: string;
  steps: string[];
  personas: string[];
  notes: string[];
}
export interface Order {
  answered: number;
  same: number;
  rows: { choice: string; named: number; mean: number | null; first: number }[];
}
export interface StudyResult {
  date: string;
  model: string;
  personas: number;
  calls: number;
  tokens: number;
  order: Order;
  refusals: { step: string; count: number; personas: string[] }[];
  ended: { id: string; front_end: string; ended: string }[];
  findings: Finding[];
}
export interface RerunRow {
  id: string;
  label: string;
  steps: string[];
  personas: string[];
  /** How many personas were rerun. */
  of: number;
  before: number;
  after: number;
  still: string[];
}
export interface RerunResult {
  date: string;
  model: string;
  personas: number;
  calls: number;
  tokens: number;
  rows: RerunRow[];
  ended: { id: string; front_end: string; ended: string }[];
  order: Order;
  refusals: { step: string; count: number; personas: string[] }[];
}
export type Ask = ReturnType<typeof makeAsk>;
export type Deps = (card: PersonaCard) => Promise<object> | object;

export declare const PERSONAS_FILE: string;
export declare const FRONT_ENDS: readonly string[];
export declare const ORDER_IDS: readonly string[];
export declare const MODULES: Readonly<Record<string, string>>;
export declare const MAX_CALLS_PER_PERSONA: number;
export declare function cardProblem(card: Record<string, unknown>): string | undefined;
export declare function loadPersonas(file?: string): PersonaCard[];
export declare function cleanText(value: unknown, max?: number): string;
export declare function makeAsk(opts: { llm: object; engine: object; z: object; maxOutputTokens?: number }): {
  persona: (...args: unknown[]) => Promise<unknown>;
  group: (...args: unknown[]) => Promise<unknown>;
  match: (...args: unknown[]) => Promise<unknown>;
};
export declare function areaOf(step: string): string;
export declare function browserReview(out: { review_sections: { title: string; lines: string[] }[] }): string[];
export declare function installScreen(readme: string): string;
export declare function wizardDeps(opts: {
  modules: Record<string, unknown>;
  engine: object;
  work: string;
  readme: string;
  exampleAnswers: string;
}): (card: PersonaCard) => object;
export declare function runPersona(opts: { card: PersonaCard; ask: Ask; deps: object }): Promise<PersonaRun>;
export declare function study(opts: {
  cards: PersonaCard[];
  ask: Ask;
  deps: Deps;
  out: string;
  workers?: number;
  log?(line: string): void;
  date: string;
}): Promise<{ runs: PersonaRun[]; notes: (Note & { id: string; persona: string })[]; result: StudyResult }>;
export declare function rerun(opts: {
  cards: PersonaCard[];
  ask: Ask;
  deps: Deps;
  out: string;
  before: StudyResult;
  fixed: string[];
  workers?: number;
  log?(line: string): void;
  date: string;
}): Promise<{ runs: PersonaRun[]; result: RerunResult }>;
export declare function endedRuns(runs: PersonaRun[]): { id: string; front_end: string; ended: string }[];
export declare function findingsTable(findings: Finding[], top?: number): string;
export declare function orderTable(order: Order): string;
export declare function rerunTable(rows: RerunRow[]): string;
