import { z } from 'zod';
import type { HostAdapter } from '../../contracts/host.js';

// SCP Server.serverLiveInfo is nullable. Never infer a power state from a missing reading.
const server = z.object({
  id: z.number().int(),
  serverLiveInfo: z.object({
    state: z.enum([
      'NOSTATE',
      'RUNNING',
      'BLOCKED',
      'PAUSED',
      'SHUTDOWN',
      'SHUTOFF',
      'CRASHED',
      'PMSUSPENDED',
      'DISK_SNAPSHOT',
    ]),
  }),
});

// Inspection only. SCP power controls cannot release a billing contract.
export function netcup(send: typeof fetch = fetch): Pick<HostAdapter, 'inspect'> {
  return {
    async inspect(service, token) {
      if (!/^[1-9]\d{0,9}$/.test(service) || Number(service) > 2147483647)
        throw new Error('Expected a numeric Netcup server ID.');
      try {
        const response = await send(`https://www.servercontrolpanel.de/scp-core/api/v1/servers/${service}`, {
          redirect: 'error',
          signal: AbortSignal.timeout(20000),
          headers: { Authorization: `Bearer ${token.reveal()}`, Accept: 'application/json' },
        });
        if (response.ok) {
          const result = server.safeParse(await response.json());
          if (result.success && String(result.data.id) === service)
            return { service, state: result.data.serverLiveInfo.state };
        }
      } catch {
        // Transport errors and invalid response bodies may contain credentials.
      }
      throw new Error('Could not verify Netcup server state.');
    },
  };
}
