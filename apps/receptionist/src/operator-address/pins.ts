// Static Linux CLI from pkgs.tailscale.com/stable. Verify each archive against its .sha256
// and hash the extracted CLI separately. The system daemon remains operator-managed.
import type { CloudflaredPins } from '../tunnel/pins.js';

export const TAILSCALE_PINS: CloudflaredPins = {
  version: '1.106.6',
  binaryName: 'tailscale',
  purpose: 'connect to Tailscale',
  alternative: 'Install Tailscale from https://tailscale.com/download or choose your own private address.',
  url: (asset) => `https://pkgs.tailscale.com/stable/${asset}`,
  assets: {
    'linux-x64': {
      asset: 'tailscale_1.106.6_amd64.tgz',
      format: 'tgz',
      assetSha256: 'c5913f5e0ffe507759df6bdc318c6668b808dd798dd48ccdb085403c3b702eb7',
      binarySha256: '874b57e573419c8500963bdb58e8e32b4da6bceb5495b1bd1e2bc05ee33d5db5',
    },
    'linux-arm64': {
      asset: 'tailscale_1.106.6_arm64.tgz',
      format: 'tgz',
      assetSha256: '76acc25127c51ea02241030e996e986144d8b9e1097140bba84bd37853ed0c28',
      binarySha256: 'd260234fea46a964294aa893207d5b1ad8c38e04f5a025a70487ffc3ad53967b',
    },
  },
};
