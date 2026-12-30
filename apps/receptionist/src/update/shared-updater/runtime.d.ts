import type { KeyObject } from 'node:crypto';
export interface SharedCore {
  updatesOn(home: string): boolean;
  verifyManifest(bytes: Uint8Array, signature: string, key: KeyObject, product: string): { version: string };
  judge(
    manifest: unknown,
    installed: string,
  ): null | {
    summary: string;
    kind: 'easy' | 'breaking';
    guarded: boolean;
    breaks: { plain: string }[];
    skippedBreaking: string[];
  };
  checkFile(manifest: unknown, name: string, bytes: Uint8Array): void;
}

export declare const core: SharedCore | null;
