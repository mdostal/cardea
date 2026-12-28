// Types of ariadne-judge-lib.mjs, for ariadne-judge.e2e.ts.
export type Phase = 'main' | 'live';

export interface ViewportRun {
  phase: Phase;
  size: string;
  // biome-ignore lint/suspicious/noExplicitAny: Ariadne's graph.json, read as it is.
  graph: any;
  // biome-ignore lint/suspicious/noExplicitAny: Ariadne's measures.json, read as it is.
  measures: any;
}

export interface ContrastResult {
  phase: Phase;
  size: string;
  theme: 'light' | 'dark';
  screen: string;
  /** Failing elements, or -1 when the screen could not be opened. */
  failures: number;
  nodes: Array<{ target: string; data: unknown }>;
  error?: string;
}

/** A flow walked by script where Ariadne cannot reach its end, counted as Ariadne counts a flow. */
export interface Walk {
  name: string;
  size: string;
  found: boolean;
  reason: string | null;
  steps: number;
  clicks: number;
  typingFields: number;
  screens: number;
  /** The wizard steps passed on the way, by title. */
  wizardSteps: string[];
  path: string[];
}

/** The first press of a flow from the live panel at one size (PANT-2739). */
export interface Start {
  flow: string;
  size: string;
  phase: Phase;
  /** What is pressed first, as Ariadne names an action: `link "Approvals"`, `button "More"`. */
  press: string;
  box: { x: number; y: number; width: number; height: number } | null;
  /** The whole control is inside the window and a press at its centre lands on it. */
  onScreen: boolean;
  /** At least TOUCH px wide and high. */
  bigEnough: boolean;
  reason: string | null;
}

export const STARTS: ReadonlyArray<{ flow: string; screen?: string; control?: string }>;
export const TOUCH: number;
export const READ_OPERATIONS: readonly string[];
export const EXTRA_SCREENS: readonly string[];
export const ACTION_PATTERNS: readonly string[];
export const LIVE_OPERATIONS: readonly string[];
export const FLOWS: ReadonlyArray<Record<string, unknown>>;
export const LIVE_FLOWS: ReadonlyArray<Record<string, unknown>>;
export const MAIN_FLOWS: ReadonlyArray<Record<string, unknown>>;
export const TYPING: ReadonlyArray<{ match: string; value: string }>;
export const PRIORITIES: readonly string[];
export const SIZES: { desktop: { width: number; height: number }; mobile: { width: number; height: number } };
export function crawlConfig(input: {
  origin: string;
  statePath: string;
  reads?: readonly string[];
}): Record<string, unknown>;
export function liveCrawlConfig(input: {
  origin: string;
  statePath: string;
  reads?: readonly string[];
}): Record<string, unknown>;
export function summarize(
  runs: ViewportRun[],
  contrast: ContrastResult[],
  opts: { origin: string; walks?: Walk[]; starts?: Start[] },
): Record<string, string>;
