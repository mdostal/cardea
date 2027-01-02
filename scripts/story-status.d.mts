// Types for the tests that import the story status check (scripts/story-status.mjs).
export declare const EPICS_DIR: string;
export declare const LEDGER_FILE: string;
export declare const STORY_STATUSES: string[];
export declare const EPIC_STATUSES: string[];
export declare const LEDGER_KINDS: string[];
export declare const OPS_PREFIX: string;
export declare function testNames(text: string): string[];
export declare function resolvesTest(name: string, files: string[]): boolean;
export declare function mergedTickets(root: string): Set<string> | undefined;
export declare function checkStories(root: string, merged?: Set<string>, waitingStories?: string[]): string[];
