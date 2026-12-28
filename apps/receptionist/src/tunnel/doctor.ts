// The tunnel's doctor findings, all offline: a provider is set, the pinned binary is present and matches
// its hash (cloudflared only), and `public_base_url` is https. f3-doctor collects them when it is on dev.

import { installedBinaryMatches } from './binary.js';
import { validateOwnUrl } from './own-url.js';
import { CLOUDFLARED_PINS, type CloudflaredPins } from './pins.js';
import { OWN_ADDRESS_ALTERNATIVE } from './port.js';
import type { TunnelSetting } from './setting.js';

export interface TunnelFinding {
  id: 'tunnel.provider' | 'tunnel.binary' | 'tunnel.public_base_url';
  level: 'ok' | 'warn' | 'fail';
  message: string;
}

export interface TunnelDoctorInput {
  home: string;
  platform: string;
  arch: string;
  settings: { public_base_url?: string; tunnel?: TunnelSetting };
  pins?: CloudflaredPins;
}

export function tunnelFindings(input: TunnelDoctorInput): TunnelFinding[] {
  const pins = input.pins ?? CLOUDFLARED_PINS;
  const findings: TunnelFinding[] = [];
  const provider = input.settings.tunnel?.provider;
  if (provider === undefined) {
    findings.push({
      id: 'tunnel.provider',
      level: 'warn',
      message: 'No public address provider is set; run the setup wizard so callers can reach Cardea.',
    });
  } else {
    findings.push({ id: 'tunnel.provider', level: 'ok', message: `Public address provider: ${provider}.` });
  }

  if (provider === 'cloudflared') {
    const state = installedBinaryMatches(input.home, input.platform, input.arch, pins);
    const binary: Record<typeof state, TunnelFinding> = {
      ok: {
        id: 'tunnel.binary',
        level: 'ok',
        message: `cloudflared ${pins.version} is installed and matches its pin.`,
      },
      missing: {
        id: 'tunnel.binary',
        level: 'warn',
        message: `cloudflared ${pins.version} is not installed yet; it is fetched and verified at the next start.`,
      },
      mismatch: {
        id: 'tunnel.binary',
        level: 'fail',
        message: `The installed cloudflared does not match the pinned SHA-256 of ${pins.version}; it is replaced at the next start and is not run before.`,
      },
      unsupported: {
        id: 'tunnel.binary',
        level: 'fail',
        message: `cloudflared has no pinned asset for ${input.platform}-${input.arch}. ${OWN_ADDRESS_ALTERNATIVE}`,
      },
    };
    findings.push(binary[state]);
  }

  const url = input.settings.public_base_url;
  if (url === undefined) {
    findings.push({ id: 'tunnel.public_base_url', level: 'warn', message: 'public_base_url is not set.' });
  } else {
    try {
      validateOwnUrl(url);
      findings.push({ id: 'tunnel.public_base_url', level: 'ok', message: 'public_base_url is an https address.' });
    } catch (error) {
      findings.push({ id: 'tunnel.public_base_url', level: 'fail', message: (error as Error).message });
    }
  }
  return findings;
}
