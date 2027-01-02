// Types for the tests that import the scrub (scripts/scrub-host-paths.mjs).
export declare const PREFIX_TABLE: ReadonlyArray<{ from: string; to: string }>;
export declare function prefixPattern(from: string, flags?: string): RegExp;
export declare function scrubText(text: string): string;
export declare function hostRoots(dir: string, extra?: string): string[];
