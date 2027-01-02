// `tunnel.status` (s1-wizard-e2e): how callers reach this install, read from the stored install
// settings with the offline doctor checks. Starts nothing and reaches no network.
import type { HomePath } from '../home/resolve.js';
import type { TunnelStatus } from '../operations/types.js';
import { openSystemStore } from '../store/system-store.js';
import { tunnelFindings } from './doctor.js';

export async function readTunnelStatus(home: HomePath): Promise<TunnelStatus> {
  const system = await openSystemStore(home);
  let stored: Record<string, string>;
  try {
    stored = { ...(await system.installSettings()) };
  } finally {
    await system.close();
  }
  const provider = stored['tunnel.provider'];
  const publicBaseUrl = stored.public_base_url;
  const findings = tunnelFindings({
    settings: {
      ...(publicBaseUrl === undefined ? {} : { public_base_url: publicBaseUrl }),
      ...(provider === undefined ? {} : { tunnel: { provider } }),
    },
  });
  return {
    ...(provider === undefined ? {} : { provider }),
    ...(publicBaseUrl === undefined ? {} : { publicBaseUrl }),
    findings,
  };
}
