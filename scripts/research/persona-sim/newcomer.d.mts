// Types for the test of the newcomer check (scripts/research/persona-sim/newcomer.mjs, PANT-3698).
import type { Ask, PersonaCard, PersonaRun } from './run.mjs';

export type Computer = 'mac' | 'windows' | 'linux' | 'tablet';
export interface Texts {
  site: string;
  intro: string;
  runInstall: string;
  install: string;
}
export interface Screen {
  id: string;
  title: string;
  text: string;
}
export interface Journey {
  computer: Computer;
  reached_setup: boolean;
  stopped_at: string | null;
  screens: string[];
}
export interface JourneyRun extends PersonaRun {
  journey?: Journey;
}
export interface JourneyRow {
  persona: string;
  computer: Computer | null;
  reached_setup: boolean;
  stopped_at: string | null;
  created: boolean | null;
  ended: string | null;
}
export interface JourneySummary {
  finding: string;
  date: string;
  version: string;
  simulated: true;
  model: string;
  personas: number;
  reached_setup: number;
  stopped: number;
  allowed: number;
  verdict: 'fixed' | 'open';
  calls: number;
  tokens: number;
  by_computer: Record<string, { personas: number; stopped: number }>;
  stopped_at: Record<string, number>;
  rows: JourneyRow[];
  ended: { id: string; front_end: string; ended: string }[];
}
export type PersonaFn = (shape: string, screen: string) => Promise<Record<string, unknown>>;

export declare const CHECK_VERSION: string;
export declare const SETUP_ADDRESS: string;
export declare const COMPUTERS: Computer[];
export declare function loadTexts(dir?: string): Texts;
export declare function macSteps(runInstall: string, version?: string): string[];
export declare function terminalLines(version?: string): string[];
export declare function siteScreen(html: string, computer: Computer, version?: string): string;
export declare function screensFor(computer: Computer, texts: Texts, version?: string): Screen[];
export declare function siteJourney(
  texts: Texts,
  version?: string,
): (opts: { persona: PersonaFn; run: JourneyRun & { trail: string[] } }) => Promise<void>;
export declare function journeySummary(
  runs: JourneyRun[],
  opts: { finding: string; allowed: number; date: string },
): JourneySummary;
export declare function newcomerCheck(opts: {
  cards: PersonaCard[];
  ask: Ask;
  deps: (card: PersonaCard) => Promise<object>;
  out: string;
  workers?: number;
  log?: (line: string) => void;
  date: string;
  finding?: string;
  allowed?: number;
}): Promise<{ runs: JourneyRun[]; notes: unknown[]; summary: JourneySummary }>;
export declare function markFinding(
  text: string,
  id: string,
  change: { status: 'fixed' | 'open'; fixed_by?: { ticket: string; test: string }; run?: string },
): string;
