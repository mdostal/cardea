// Types for the test of the setup pages check (scripts/research/persona-sim/setup-pages.mjs, PANT-3715).
import type { Ask, PersonaCard, PersonaRun } from './run.mjs';

export interface Page {
  file: string;
  id: string;
  before: string;
}
export interface PageScreen {
  id: string;
  file: string;
  text: string;
}
export interface PagesAnswer {
  monthly: string;
  per_minute: string;
  voice_page: string;
  voice_button: string;
}
export interface PagesRun extends PersonaRun {
  pages: { stopped_at: string | null; seen: string[]; answer: PagesAnswer | null };
  ended?: string;
}
export interface PagesRow {
  persona: string;
  stopped_at: string | null;
  monthly: string | null;
  per_minute: string | null;
  says_cost: boolean;
  voice_page: string | null;
  voice_button: string | null;
  finds_voice: boolean;
}
export interface PagesSummary {
  date: string;
  simulated: true;
  pages: string;
  model: string;
  personas: number;
  stopped: number;
  cost_unclear: number;
  voice_not_found: number;
  calls: number;
  tokens: number;
  rows: PagesRow[];
  ended: unknown;
}
export interface FindingSummary {
  finding: string;
  date: string;
  simulated: true;
  model: string;
  runs: number;
  personas: number;
  stopped: number;
  allowed: number;
  cost_unclear?: number;
  voice_not_found?: number;
  verdict: 'fixed' | 'open';
  by_run: {
    date: string;
    personas: number;
    stopped: number;
    missing: number;
    stopped_at: Record<string, string | null>;
    calls: number;
    tokens: number;
  }[];
}

export declare const CHECK_DIR: string;
export declare const FINDINGS: readonly string[];
export declare const PAGES: readonly Page[];
export declare const VOICE_PAGES: readonly string[];
export declare const VOICE_ANSWERS: readonly string[];
export declare const DEMO_NOTE: string;
export declare const QUESTION: string;
export declare const FIXED_BY: Record<string, { ticket: string; test: string }>;
export declare function loadPages(dir: string): Record<string, string>;
export declare function screensOf(texts: Record<string, string>): PageScreen[];
export declare function saysMonthly(text: unknown): boolean;
export declare function saysPerMinute(text: unknown): boolean;
export declare function findsVoice(page: unknown, button: unknown): boolean;
export declare function pagesRun(opts: { card: PersonaCard; ask: Ask; screens: PageScreen[] }): Promise<PagesRun>;
export declare function rowOf(run: PagesRun): PagesRow;
export declare function runSummary(runs: PagesRun[], opts: { date: string; pages: string }): PagesSummary;
export declare function personasOf(finding: string): string[];
export declare function findingSummary(finding: string, runs: PagesSummary[], personas?: string[]): FindingSummary;
