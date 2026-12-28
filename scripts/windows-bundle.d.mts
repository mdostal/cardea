// Types for the tests that import the Windows bundle builder (scripts/windows-bundle.mjs).
export interface ZipEntry {
  name: string;
  size: number;
  mode: number;
  isLink: boolean;
  head(length?: number): Buffer;
  data(): Buffer;
}
export interface BundleFacts {
  version: string;
  bytes: number;
  files: number;
  unpacked: number;
  longest: number;
}
export declare const TOP: string;
export declare const PATH_BUDGET: number;
export declare const MAX_BUNDLE_BYTES: number;
export declare const WINDOWS_NATIVE: string[];
export declare function bundleName(version: string): string;
export declare function bundleMessage(version: string, digest: string): string;
export declare function binaryKind(head: Buffer): string | undefined;
export declare function windowsPathProblems(names: string[], budget?: number): string[];
export declare function readZip<T>(file: string, use: (entries: ZipEntry[]) => T): T;
export declare function bundleProblems(entries: ZipEntry[], version: string): string[];
export declare function checkBundle(zip: string, keysDir: string): BundleFacts;
export declare function prepareForWindows(app: string): {
  copied: number;
  dropped: number;
  maps: number;
  trimmed: number;
};
export declare function main(argv: string[], platform?: string): Promise<number>;
