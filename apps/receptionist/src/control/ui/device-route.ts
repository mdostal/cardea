// "Add a device" on the Devices page (PANT-3603, D135): a one-time sign-in code for another device, made without a
// terminal. Not an operation: the operator API with a token and MCP have no form of it. Trust rules:
// - only a signed-in browser session, from a page of this listener, on the computer and account Cardea runs as
//   (`isThisComputer`). A program of that account could already run `cardea ui pair`, so nothing new is let in, and a
//   session on another device, or one that was stolen, can never make more devices;
// - the new device reaches the receptionists this session reaches and no more;
// - with no address another device can open, no code is made;
// - the code is in this one answer and nowhere else; only its digest is stored. The QR code holds the address only.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { encode } from 'uqr';
import { z } from 'zod';
import type { HomePath } from '../../home/resolve.js';
import { completeUiSession } from '../../home/token.js';
import { apiError } from '../api/errors.js';
import type { OriginPolicy } from '../guards.js';
import { createPairing, formatCode, PAIRING_TTL_MS } from './pairing.js';
import { signedInPerson } from './person-route.js';

export const DEVICE_ROUTE = '/api/v1/ui/device';
export const HERE_ROUTE = '/api/v1/ui/here';

export interface DeviceRouteDeps {
  home: HomePath;
  policy: OriginPolicy;
  /** Whether the request comes from the computer Cardea runs on. */
  thisComputer(request: FastifyRequest): Promise<boolean>;
  /** Every receptionist's name. */
  receptionists(): Promise<string[]>;
  /** The page another device opens; undefined when only this computer reaches Cardea. */
  address(): Promise<string | undefined>;
  clock?: () => number;
}

/** The QR code of `address` as rows of 0 and 1, which the page draws. */
function qrRows(address: string): string[] {
  return encode(address, { border: 2 }).data.map((row) => row.map((dark) => (dark ? '1' : '0')).join(''));
}

export function registerDeviceRoute(app: FastifyInstance, deps: DeviceRouteDeps): void {
  // The page asks this as it opens on the computer Cardea runs on (PANT-3650). That computer signs in without a code
  // and reaches every receptionist, so a session from before one was made is brought up to date instead of refused.
  app.post(HERE_ROUTE, { bodyLimit: 1024 }, async (request, reply) => {
    const caller = signedInPerson(request, reply, deps.policy);
    if (caller === undefined) return reply;
    if (!z.strictObject({}).safeParse(request.body).success) return apiError(reply, 'invalid_input');
    if (!(await deps.thisComputer(request))) return reply.send({ state: 'elsewhere' });
    const changed = completeUiSession(deps.home, caller.id, await deps.receptionists());
    return reply.send({ state: changed ? 'completed' : 'complete' });
  });
  app.post(DEVICE_ROUTE, { bodyLimit: 1024 }, async (request, reply) => {
    const caller = signedInPerson(request, reply, deps.policy);
    if (caller === undefined) return reply;
    if (!z.strictObject({}).safeParse(request.body).success) return apiError(reply, 'invalid_input');
    if (!(await deps.thisComputer(request))) return reply.send({ state: 'elsewhere' });
    const address = await deps.address();
    if (address === undefined) return reply.send({ state: 'no_address' });
    const now = new Date(deps.clock?.() ?? Date.now());
    const code = createPairing(deps.home, { receptionists: caller.receptionists, name: null }, now);
    return reply.send({
      state: 'ready',
      code: formatCode(code),
      minutes: PAIRING_TTL_MS / 60_000,
      address,
      qr: qrRows(address),
    });
  });
}
