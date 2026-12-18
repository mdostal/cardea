// Types for the tests that import the docs check (scripts/docs-check.mjs).
import type { Command } from 'commander';

export declare function commandsIn(text: string): string[][];
export declare function checkCommands(root: string, program: Command, patterns?: string[]): string[];
export declare function checkInstallRehearsalSync(root?: string): string[];
export declare function checkLiveChecks(root?: string): string[];
