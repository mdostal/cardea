// `tunnel.status` (s1-wizard-e2e): how callers reach this install, read from the stored install
// settings with the offline doctor checks. Starts nothing and reaches no network.
import { arch, platform } from 'node:process';
import type { HomePath } from '../home/resolve.js';
import type { TunnelStatus } from '../operations/types.js';
import { openSystemStore } from '../store/system-store.js';
import { tunnelFindings } from './doctor.js';
import { TUNNEL_PROVIDER_IDS } from './port.js';

export async function readTunnelStatus(home: HomePath): Promise<TunnelStatus> {
  const system = await openSystemStore(home);
  let stored: Record<string, string>;
  try {
    stored = { ...(await system.installSettings()) };
  } finally {
    await system.close();
  }
  const provider = TUNNEL_PROVIDER_IDS.find((id) => id === stored['tunnel.provider']);
  const publicBaseUrl = stored.public_base_url;
  const findings = tunnelFindings({
    home,
    platform,
    arch,
    settings: {
      ...(publicBaseUrl === undefined ? {} : { public_base_url: publicBaseUrl }),
      ...(provider === undefined ? {} : { tunnel: { provider } }),
    },
  });
  return {
    ...(stored['tunnel.provider'] === undefined ? {} : { provider: stored['tunnel.provider'] }),
    ...(publicBaseUrl === undefined ? {} : { publicBaseUrl }),
    findings,
  };
}
