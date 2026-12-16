// Types for the tests that import the Meet fixture rules (scripts/meet-capture/rules.mjs).
export declare const STATES: { id: string; title: string; fixtures: string[]; how: string }[];
export declare const FIXTURE_IDS: string[];
export declare const FIXTURE_DIR: string;
export declare const PROVENANCES: string[];
export declare function checkFixture(
  text: string,
  where: { id: string; dir: string },
): { line: number; rule: string }[];
