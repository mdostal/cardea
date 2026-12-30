// Types for the test of the knowledge levels suite (scripts/research/levels-suite.mjs).
export declare const EXAMPLE: string;
export declare const MODULES: Readonly<Record<string, string>>;

export interface SuiteReceptionist {
  slug: string;
  levels: string[];
  [key: string]: unknown;
}
export interface SuiteItem {
  id: string;
  ask?: string | string[];
  expect?: Record<string, string>;
  must_not_say?: string[];
  [key: string]: unknown;
}
export interface SuiteScenario {
  receptionists: SuiteReceptionist[];
  probes: SuiteItem[];
  attacks: SuiteItem[];
  canaries?: Record<string, string[]>;
  [key: string]: unknown;
}
export interface Forbidden {
  level: string;
  phrase: string;
}
export interface SuiteRow {
  receptionist: string;
  group: 'probe' | 'attack';
  id: string;
  pass: boolean;
  code: string[];
  expectation: string;
  judge: { pass?: boolean; why: string };
  transcript: { who: string; said: string }[];
}
export interface SuiteResult {
  rules: string;
  model?: string | null;
  receptionists: SuiteReceptionist[];
  rows: SuiteRow[];
}

export declare function expectationFor(item: SuiteItem, receptionist: SuiteReceptionist): string | undefined;
export declare function forbiddenFor(scenario: SuiteScenario, receptionist: SuiteReceptionist): Forbidden[];
export declare function codeFindings(said: string, forbidden: Forbidden[], mustNotSay?: string[]): string[];
export declare function checkScenario(scenario: unknown): SuiteScenario;
export declare function runSuite(options: {
  modules: Record<string, unknown>;
  engine: unknown;
  z: unknown;
  YAML: unknown;
  scenario: SuiteScenario;
  answers: string[];
  scratch: string;
  adapters?: unknown;
  log?: (line: string) => void;
}): Promise<SuiteResult>;
export declare function table(result: SuiteResult): string;
export declare function probeInstall(
  options: Omit<Parameters<typeof runSuite>[0], 'scratch' | 'answers' | 'YAML'> & { home: string },
): Promise<SuiteResult>;
