// What a pinned tool is: one version of a program Cardea fetches into the instance home, with the SHA-256 of
// every asset and of the executable as installed (`tunnel/binary.ts` does the fetch). The tables live
// beside what uses them: the Tailscale client (`operator-address/pins.ts`) and the local voice server
// (`adapters/voice-runtime/livekit/pins.ts`). To move a pin, download every asset, hash it and compare it
// with the digest its publisher gives; never copy a hash without downloading the asset.

/**
 * `raw`: the asset is the executable. `tgz`: a gzipped tar holding the executable. `zip`: a zip archive
 * holding the executable (`<name>.exe`, the Windows assets).
 */
export type AssetFormat = 'raw' | 'tgz' | 'zip';

export interface ToolAssetPin {
  asset: string;
  format: AssetFormat;
  /** SHA-256 of the downloaded asset, checked before anything is written. */
  assetSha256: string;
  /** SHA-256 of the executable as installed; equals `assetSha256` for raw assets. `doctor` checks it offline. */
  binarySha256: string;
}

export interface ToolPins {
  version: string;
  /** The executable's name in the archive and on disk. */
  binaryName: string;
  /** What the tool is for, in "Cardea cannot <purpose> here". */
  purpose: string;
  /** The way round a failed fetch, appended to every error. */
  alternative: string;
  /** The download URL of an asset of this version. */
  url(asset: string): string;
  /** Keyed `<process.platform>-<process.arch>`. A missing key means the platform has no asset. */
  assets: Readonly<Record<string, ToolAssetPin>>;
}
