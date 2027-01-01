// Opening the operator UI on the computer Cardea runs on (PANT-3561): no code to type. A person who installs
// Cardea opens its page and is in; every other device still needs the one-time code. Trust rules: the
// connection comes from a loopback address, the page was opened at a loopback name, nothing says a proxy or
// a tunnel passed the request on, and on Linux the program at the other end runs as the same account as Cardea
// (another person on the computer, or a proxy running as a service, gets the code screen).
// A session the shared page opened (PANT-4908) is never this computer, whatever the headers say.
// `CARDEA_UI_SIGN_IN=code` asks for a code here too. Same origin is checked by the route before this.
import { readFile } from 'node:fs/promises';
import type { FastifyRequest } from 'fastify';
import { callerOf } from '../../http/auth.js';

/** Set to `code`, every browser needs a one-time code, also on this computer. */
export const SIGN_IN_ENV = 'CARDEA_UI_SIGN_IN';

const LOOPBACK_HOST = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?$/i;
const LOOPBACK_PEER = /^(?:::ffff:)?127\.\d{1,3}\.\d{1,3}\.\d{1,3}$|^::1$/i;

/** Headers a proxy or a tunnel adds: with any of them the browser may be anywhere. */
const PASSED_ON =
  /^(?:forwarded|via|x-forwarded(?:-.+)?|x-real-ip|x-original-.+|true-client-ip|cf-.+|cdn-loop|tailscale-.+)$/i;

/** Who owns the other end of a connection; `unknown` where the system does not tell. */
export type PeerOwner = 'same' | 'other' | 'unknown';

/** A loopback address as `/proc/net/tcp` and `/proc/net/tcp6` write it. */
const PROC_LOOPBACK = /^(?:[0-9A-F]{6}7F|0{24}01000000|0{16}FFFF0000[0-9A-F]{6}7F)$/;

/** The uid of the socket from `clientPort` to `serverPort` on loopback, in the text of a `/proc/net/tcp` table. */
export function ownerIn(table: string, clientPort: number, serverPort: number): number | undefined {
  for (const line of table.split('\n').slice(1)) {
    const [, local, remote, , , , , uid] = line.trim().split(/\s+/);
    const [localAddress, localPort] = (local ?? '').split(':');
    const [remoteAddress, remotePort] = (remote ?? '').split(':');
    if (!PROC_LOOPBACK.test(localAddress ?? '') || !PROC_LOOPBACK.test(remoteAddress ?? '')) continue;
    if (Number.parseInt(localPort ?? '', 16) !== clientPort || Number.parseInt(remotePort ?? '', 16) !== serverPort)
      continue;
    return uid === undefined ? undefined : Number.parseInt(uid, 10);
  }
  return undefined;
}

/**
 * Whether the browser's end of this connection belongs to the account Cardea runs as. Linux only.
 * Without `process.getuid` (Windows) Cardea cannot tell which account it runs as, so the answer is `other`
 * and the browser gets the code screen: an owner check that cannot run never passes (PANT-3717).
 */
export async function peerOwner(request: FastifyRequest): Promise<PeerOwner> {
  if (typeof process.getuid !== 'function') return 'other';
  if (process.platform !== 'linux') return 'unknown';
  const { remotePort, localPort } = request.socket;
  if (remotePort === undefined || localPort === undefined) return 'other';
  for (const path of ['/proc/net/tcp', '/proc/net/tcp6']) {
    const table = await readFile(path, 'utf8').catch(() => '');
    const uid = ownerIn(table, remotePort, localPort);
    if (uid !== undefined) return uid === process.getuid() ? 'same' : 'other';
  }
  return 'other';
}

/** True for a session the shared page for several companies opened (PANT-4908). */
export function cameThroughDoor(request: FastifyRequest): boolean {
  const caller = callerOf(request);
  return caller?.kind === 'ui' && caller.throughDoor === true;
}

/** True when this request may sign in without a code. */
export async function isThisComputer(
  request: FastifyRequest,
  env: Record<string, string | undefined>,
  owner: (request: FastifyRequest) => Promise<PeerOwner> = peerOwner,
): Promise<boolean> {
  if (env[SIGN_IN_ENV]?.trim().toLowerCase() === 'code') return false;
  if (cameThroughDoor(request)) return false;
  if (!LOOPBACK_HOST.test(request.headers.host ?? '')) return false;
  if (!LOOPBACK_PEER.test(request.socket.remoteAddress ?? '')) return false;
  if (Object.keys(request.headers).some((name) => PASSED_ON.test(name))) return false;
  return (await owner(request)) !== 'other';
}

/**
 * Whether this request may see the other Cardeas of this computer and add one (s29-org-menu, D140): the browser is on
 * this computer (`isThisComputer`) and its session reaches every receptionist of this install. A device signed in with
 * a code, or a session for some receptionists only, never learns that another install exists.
 */
export async function seesThisComputer(
  request: FastifyRequest,
  env: Record<string, string | undefined>,
  reach: readonly string[],
  everyone: readonly string[],
  owner?: (request: FastifyRequest) => Promise<PeerOwner>,
): Promise<boolean> {
  if (!everyone.every((slug) => reach.includes(slug))) return false;
  return isThisComputer(request, env, owner);
}
