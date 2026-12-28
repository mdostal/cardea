// Types for the tests that import the docs check (scripts/docs-check.mjs).
import type { Command } from 'commander';

export declare function commandsIn(text: string): string[][];
export declare function checkCommands(root: string, program: Command, patterns?: string[]): string[];
export declare function checkInstallRehearsalSync(root?: string): string[];
export declare function checkLiveChecks(root?: string): string[];
export declare const INTERNAL_WORDS: string[];
export declare function checkInternalWords(root?: string, files?: string[], words?: string[]): string[];
export declare function firstScreen(readme: string): string;
export declare function checkReadmeClaims(root?: string, ledger?: unknown): string[];
export declare function checkSitePageClaims(root?: string, ledger?: unknown): string[];
export declare function headingAnchor(heading: string): string;
export declare function checkLinks(root?: string, files?: string[]): string[];
