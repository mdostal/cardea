// Types for the tests that import the zip writer (scripts/zip-folder.mjs).
export declare function crc32(buf: Uint8Array): number;
export declare function zipFolder(parent: string, name: string, target: string): number;
