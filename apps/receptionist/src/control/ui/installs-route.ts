// The other Cardeas of this computer in the company menu (s29-org-menu, PANT-3663, D140), and "Add an organisation".
// Not an operation: the operator API with a token and MCP have no form of it (operations/exclusions.ts says why).
// Trust rules:
// - installs are walled (D10, D58), so the list of them is kept in no install (home/installs-list.ts) and holds a name
//   and a local address per install, nothing else;
// - only a signed-in browser session, from a page of this listener, on the computer and account Cardea runs as
//   (`isThisComputer`), whose session reaches every receptionist of this install, is shown the list or may add an
//   organisation. Any other caller gets `{ shown: false }`, the same answer as an empty list would give a stranger: a
//   device elsewhere, or a person given some receptionists only, never learns another install exists;
// - a new organisation starts empty: nothing of this install is copied (where/new-home.ts). One is made at a time.
// - `{ check: true }` asks, after the list is shown, which separate Cardeas answer (PANT-3702); the probe goes only to
//   the listed loopback addresses, follows no redirect and carries no token or cookie (home/install-probe.ts);
// - `{ forget: <address> }` takes one listed Cardea that does not answer off the list, and nothing else: no home, file
//   or service of it is touched, and it adds itself again when it starts. One that answers, or this one, is refused.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { answers } from '../../home/install-probe.js';
import { type InstallEntry, type InstallsList, installName, localAddress } from '../../home/installs-list.js';
import type { NewHome } from '../../where/new-home.js';
import { apiError } from '../api/errors.js';
import type { OriginPolicy } from '../guards.js';
import { signedInPerson } from './person-route.js';

export const INSTALLS_ROUTE = '/api/v1/ui/installs';

const body = z.union([
  z.strictObject({}),
  z.strictObject({ add: z.string().max(200) }),
  z.strictObject({ check: z.literal(true) }),
  z.strictObject({ forget: z.string().max(200) }),
]);

export interface InstallsRouteDeps {
  policy: OriginPolicy;
  /** Whether this browser may see the other installs: `seesThisComputer` with the listener's environment. */
  sees(request: FastifyRequest, reach: readonly string[], everyone: readonly string[]): Promise<boolean>;
  /** Every receptionist of this install, with its business name. */
  receptionists(): Promise<{ slug: string; brand: string }[]>;
  list: InstallsList;
  /** Makes a new organisation on the port this listener answers on; left out where this process cannot. */
  add?(name: string, ownPort: number): Promise<NewHome>;
  /** Whether a listed local address answers within a second; a test seam, `answers` by default. */
  probe?(address: string): Promise<boolean>;
}

/** This install as the list keeps it: its first business name, else the name it was listed under. */
function hereEntry(
  address: string,
  brands: readonly string[],
  listed: readonly InstallEntry[],
): InstallEntry | undefined {
  const name =
    brands.map(installName).find((one) => one !== undefined) ?? listed.find((one) => one.address === address)?.name;
  return name === undefined ? undefined : { name, address };
}

export function registerInstallsRoute(app: FastifyInstance, deps: InstallsRouteDeps): void {
  let adding = false;
  app.post(INSTALLS_ROUTE, { bodyLimit: 1024 }, async (request, reply) => {
    const caller = signedInPerson(request, reply, deps.policy);
    if (caller === undefined) return reply;
    const parsed = body.safeParse(request.body);
    if (!parsed.success) return apiError(reply, 'invalid_input');
    const receptionists = await deps.receptionists();
    const everyone = receptionists.map((one) => one.slug);
    if (!(await deps.sees(request, caller.receptionists, everyone))) return reply.send({ shown: false });

    const port = request.socket.localPort;
    if (port === undefined) return reply.send({ shown: false });
    const address = localAddress(port);
    const probe = deps.probe ?? answers;
    if ('check' in parsed.data) {
      const others = deps.list.read().filter((one) => one.address !== address);
      const running = await Promise.all(others.map((one) => probe(one.address).catch(() => false)));
      return reply.send({
        shown: true,
        running: Object.fromEntries(others.map((one, at) => [one.address, running[at] === true])),
      });
    }
    if ('forget' in parsed.data) {
      const gone = parsed.data.forget;
      const listed = deps.list.read().find((one) => one.address === gone);
      if (listed === undefined || gone === address)
        return apiError(reply, 'gone', 'That Cardea is no longer on the list.');
      if (await probe(gone).catch(() => false))
        return apiError(reply, 'invalid_input', `${listed.name} is running now, so it stays on the list.`);
      try {
        deps.list.forget(gone);
      } catch (error) {
        request.log.warn({ err: error }, 'the list of Cardeas on this computer could not be written');
        return apiError(reply, 'internal_error', 'The list could not be changed. Try again.');
      }
      return reply.send({ shown: true, others: deps.list.read().filter((one) => one.address !== address) });
    }
    if ('add' in parsed.data) {
      const name = installName(parsed.data.add);
      if (name === undefined) return apiError(reply, 'invalid_input', 'Give the organisation a name.');
      if (deps.add === undefined)
        return apiError(reply, 'unsupported_surface', 'This Cardea cannot add an organisation.');
      if (adding) return apiError(reply, 'rate_limited', 'Another organisation is being added. Wait for it first.');
      adding = true;
      try {
        return reply.send({ shown: true, added: await deps.add(name, port) });
      } catch (error) {
        request.log.warn({ err: error }, 'adding an organisation failed');
        return apiError(
          reply,
          'internal_error',
          'The organisation could not be added. Try again, or run `cardea setup prepare` with a new CARDEA_HOME at a terminal.',
        );
      } finally {
        adding = false;
      }
    }
    // Keeps this install's own entry current, best effort: a list that cannot be written still shows what it holds.
    const listed = deps.list.read();
    const here = hereEntry(
      address,
      receptionists.map((one) => one.brand),
      listed,
    );
    if (here !== undefined) {
      try {
        deps.list.remember(here);
      } catch (error) {
        request.log.warn({ err: error }, 'the list of Cardeas on this computer could not be written');
      }
    }
    return reply.send({
      shown: true,
      here: here ?? { name: null, address },
      others: listed.filter((one) => one.address !== address),
      can_add: deps.add !== undefined,
    });
  });
}
