// What scripts/install-server wrote down about this server (PANT-2886): that a web server with automatic
// certificates stands in front of the public listener, and the addresses the outside world reaches the server at.
// The file belongs to root and holds no secret. Without it this machine is not such a server.
import { readFileSync } from 'node:fs';
import { isIP } from 'node:net';
import { networkInterfaces } from 'node:os';
import { z } from 'zod';
import { isPrivateAddress } from '../operator-address/private-ip.js';

export const SERVER_FILE = '/etc/cardea/server.json';

const schema = z.object({
  public_ips: z.array(z.string().refine((ip) => isIP(ip) !== 0)).default([]),
  ssh: z
    .string()
    .regex(/^[A-Za-z0-9._-]{1,64}$/)
    .optional(),
});

export interface ServerFacts {
  /** The addresses a DNS record has to name; empty when the server cannot tell. */
  publicIps: string[];
  /** The account the operator logs in with, for the tunnel command. */
  sshUser?: string;
}

/** The public addresses on this machine's own network cards. */
export function interfaceIps(list = networkInterfaces()): string[] {
  return Object.values(list)
    .flatMap((cards) => cards ?? [])
    .filter((card) => !card.internal && !isPrivateAddress(card.address))
    .map((card) => card.address);
}

/** The server this process runs on, or undefined on a computer nobody installed as a server. */
export function readServerFacts(file = SERVER_FILE, ips: () => string[] = interfaceIps): ServerFacts | undefined {
  let parsed: z.infer<typeof schema>;
  try {
    parsed = schema.parse(JSON.parse(readFileSync(file, 'utf8')));
  } catch {
    return undefined;
  }
  return {
    publicIps: [...new Set(parsed.public_ips.length > 0 ? parsed.public_ips : ips())],
    ...(parsed.ssh === undefined ? {} : { sshUser: parsed.ssh }),
  };
}
