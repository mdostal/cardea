// The pinned cloudflared release. Verified at build time (2026-12-12) against the release
// https://github.com/cloudflare/cloudflared/releases/tag/2026.12.0: every asset was downloaded and hashed
// locally, and the hash matched the digest GitHub publishes for the asset. For the macOS archives the
// binary inside was hashed too. The Windows asset was added on 2026-12-28 (PANT-3725) the same way: downloaded,
// hashed, and compared with the digest GitHub publishes for it. To move the pin, repeat that check for every entry; never copy a hash
// without downloading the asset.

/**
 * `raw`: the asset is the executable. `tgz`: a gzipped tar holding the executable. `zip`: a zip archive
 * holding the executable (`<name>.exe`, the Windows assets).
 */
export type AssetFormat = 'raw' | 'tgz' | 'zip';

export interface CloudflaredAssetPin {
  asset: string;
  format: AssetFormat;
  /** SHA-256 of the downloaded asset, checked before anything is written. */
  assetSha256: string;
  /** SHA-256 of the executable as installed; equals `assetSha256` for raw assets. `doctor` checks it offline. */
  binarySha256: string;
}

export interface CloudflaredPins {
  version: string;
  /**
   * The executable's name in the archive and on disk; defaults to `cloudflared`. Another pinned tool
   * (the LiveKit dev server) reuses this fetch with its own name, purpose and alternative.
   */
  binaryName?: string;
  /** What the tool is for, in "Cardea cannot <purpose> here"; defaults to the quick tunnel. */
  purpose?: string;
  /** The way round a failed fetch, appended to every error; defaults to the own-address alternative. */
  alternative?: string;
  /** The download URL of an asset of this version. */
  url(asset: string): string;
  /** Keyed `<process.platform>-<process.arch>`. A missing key means the platform has no asset. */
  assets: Readonly<Record<string, CloudflaredAssetPin>>;
}

const VERSION = '2026.12.0';

export const CLOUDFLARED_PINS: CloudflaredPins = {
  version: VERSION,
  url: (asset) => `https://github.com/cloudflare/cloudflared/releases/download/${VERSION}/${asset}`,
  assets: {
    'darwin-arm64': {
      asset: 'cloudflared-darwin-arm64.tgz',
      format: 'tgz',
      assetSha256: '898c3fbb9660b56c1badc03e9cb978e9c503c206dc9ce611126da681de726d60',
      binarySha256: '95b34a85e06aa1d11e3b62fc305fa41078f33db0774f9c6ef5a298f52b1ba9dc',
    },
    'darwin-x64': {
      asset: 'cloudflared-darwin-amd64.tgz',
      format: 'tgz',
      assetSha256: '09d1bf18ac1659e14d008e4111be2e312b0227173ace39f96219c8e1fa3bf5a7',
      binarySha256: '0a36e20797f48bf8db09baa95a99a5f1293ebdc027b46ad9bc82b3166e0d791b',
    },
    'linux-x64': {
      asset: 'cloudflared-linux-amd64',
      format: 'raw',
      assetSha256: '55a73f40dfac9bee4a3bde83d8e8ff9364ba35816c4921adca949dc4fb9ba3ef',
      binarySha256: '55a73f40dfac9bee4a3bde83d8e8ff9364ba35816c4921adca949dc4fb9ba3ef',
    },
    'linux-arm64': {
      asset: 'cloudflared-linux-arm64',
      format: 'raw',
      assetSha256: '113022beb797eb4bb1fa4a32f451aac7ea013dbfad1a55ee22b59c424bf2d373',
      binarySha256: '113022beb797eb4bb1fa4a32f451aac7ea013dbfad1a55ee22b59c424bf2d373',
    },
    // Installed as cloudflared.exe. Cloudflare publishes no Windows arm64 build.
    'win32-x64': {
      asset: 'cloudflared-windows-amd64.exe',
      format: 'raw',
      assetSha256: 'd0e5ea55d46d0d28e5b55029f5a960b08751594634eb75e43652aeeb0082bcba',
      binarySha256: 'd0e5ea55d46d0d28e5b55029f5a960b08751594634eb75e43652aeeb0082bcba',
    },
  },
};
