// The pinned livekit-server release for the local voice runtime, fetched by `cardea talk --voice` on first use with the tunnel's
// pinned-checksum mechanism (`src/tunnel/binary.ts`). Verified at build time (2026-12-12) against
// https://github.com/livekit/livekit/releases/tag/v1.14.0: each asset was downloaded and hashed locally, the
// hash matched the digest GitHub publishes for it, and the `livekit-server` binary inside was hashed too.
// The release is Apache-2.0. The Windows x64 zip was added on 2026-12-28 (PANT-3725) the same way: the
// zip and the `livekit-server.exe` inside it were hashed, and the zip's hash matched GitHub's digest.
// The Windows arm64 zip is not pinned, because the LiveKit agent bindings have no Windows arm64 build.
//
// LiveKit publishes no macOS release asset (none in the last thirty releases); on macOS the operator sets
// CARDEA_LIVEKIT_SERVER to a livekit-server installed another way, and the doctor checks that path.
import type { CloudflaredPins } from '../../../tunnel/pins.js';

const VERSION = '1.14.0';

export const LIVEKIT_SERVER_PINS: CloudflaredPins = {
  version: VERSION,
  binaryName: 'livekit-server',
  purpose: 'fetch the local voice server',
  alternative: 'Install livekit-server yourself and set CARDEA_LIVEKIT_SERVER to its absolute path.',
  url: (asset) => `https://github.com/livekit/livekit/releases/download/v${VERSION}/${asset}`,
  assets: {
    'linux-x64': {
      asset: `livekit_${VERSION}_linux_amd64.tar.gz`,
      format: 'tgz',
      assetSha256: '9e1e8fccab70d0b5c0c9a507e94d0935fa8aead7aeef9bb4140a1127a1af793b',
      binarySha256: '5d8ed93ce31a93b8bb27c9f84a299844c59f85ec47bed3b685332943c6b6eed9',
    },
    'linux-arm64': {
      asset: `livekit_${VERSION}_linux_arm64.tar.gz`,
      format: 'tgz',
      assetSha256: '30938fd4ffbee4d9e828e5c411342d7d3c9babe4dc0313b6046400ef7c4908c5',
      binarySha256: '5b70ab01aeaf14692662a36339e1a5a570622e6be369a05ac894bc9563395035',
    },
    'win32-x64': {
      asset: `livekit_${VERSION}_windows_amd64.zip`,
      format: 'zip',
      assetSha256: '9cb9013805b0f44dc03407661a966880decc49b360c62d140357ab6b09842d1e',
      binarySha256: '648892a2beaadb760a196854a360b8c8439ddbc26618babae768bce958f7c8b5',
    },
  },
};

/** True when this machine has a pinned release to download (Linux x64 and arm64, Windows x64; never macOS). */
export function hasPinnedServer(platform: string = process.platform, arch: string = process.arch): boolean {
  return Object.hasOwn(LIVEKIT_SERVER_PINS.assets, `${platform}-${arch}`);
}
