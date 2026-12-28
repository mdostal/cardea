// "Add an organisation" in the company menu (s29-org-menu, PANT-3663, D140): a new Cardea on this computer, walled
// from this one (D10, D58). It gets a home of its own beside this one, made the way `cardea setup prepare` makes one
// (the folder, the registry and an operator token, no receptionist), a user service of its own with ports of its
// own, and its setup page. Nothing of this install goes across: no receptionist, key, token, setting, memory or
// listener setting. The one thing both learn is the other's name and local address, in the account's list of
// installs (home/installs-list.ts), which neither install holds.
//
// Where this machine runs this install as a user service, the new one gets the same kind of service. Where it does
// not (macOS, a machine with no user manager, Cardea started in a window), the answer is the command that starts it.
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import type { PrepareResult } from '../core/init.js';
import { type InstallEntry, type InstallsList, installName, localAddress } from '../home/installs-list.js';
import { type HomePath, resolveHome } from '../home/resolve.js';
import { SETUP_WIZARD_PATH } from '../operations/interactive/setup-browser.js';
import { type PortFree, portFree } from './port-free.js';
import { SECOND_HOME_PORTS } from './service.js';
import type { WhereServices } from './services.js';

/** How long the new service has to answer before the page is offered anyway. */
const READY_MS = 30_000;

/** The new install, and where its setup opens. */
export type NewHome =
  /** Its service answers: open `page`. */
  | { state: 'ready'; name: string; address: string; page: string }
  /** Its service was started but did not answer in time; `page` opens once it does. */
  | { state: 'slow'; name: string; address: string; page: string }
  /** This machine runs no user service for it: `command` at a terminal starts it, then `page` opens. */
  | { state: 'terminal'; name: string; address: string; page: string; command: string };

export interface NewHomeDeps {
  /** This install's home: the new one is made beside it, never inside it. */
  home: HomePath;
  /** The port this install's operator listener answers on, so the new one never takes it. */
  ownPort: number;
  list: InstallsList;
  where?: Pick<WhereServices, 'serviceState' | 'installService' | 'servicePort' | 'removeService'>;
  /** Makes the new home: `prepareInstance`. */
  prepare(home: HomePath): Promise<PrepareResult>;
  /** The operator address of the new home's service once it answers; `ownRunningService`. */
  answers(home: HomePath): Promise<string | undefined>;
  /** Whether a port of this computer is free; default `portFree`. */
  portFree?: PortFree;
  /** Test seam. */
  readyMs?: number;
}

/** A folder name from the organisation's name: plain letters and digits only. */
export function folderSlug(name: string): string {
  const slug = name
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32)
    .replace(/-+$/, '');
  return slug === '' ? 'organisation' : slug;
}

/** A free folder beside `home`: `cardea-<slug>`, then `cardea-<slug>-2` and on. */
export function newHomeFolder(home: HomePath, name: string): string {
  const base = join(dirname(home), `cardea-${folderSlug(name)}`);
  for (let n = 1; n < 1000; n++) {
    const folder = n === 1 ? base : `${base}-${n}`;
    if (!existsSync(folder)) return folder;
  }
  throw new Error('No free folder was left for another Cardea here.');
}

/** `value` quoted for a POSIX shell. */
function quoted(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/** The listener settings of a Cardea started by hand: the first slot no Cardea and no other program uses. */
async function handPorts(
  ownPort: number,
  listed: readonly InstallEntry[],
  free: PortFree,
): Promise<{ port: number; voice: number }> {
  const used = new Set([ownPort, ownPort + 1, 8752, 8753]);
  for (const one of listed) used.add(Number(new URL(one.address).port));
  const { operator, step, voiceBase, voiceStep, slots } = SECOND_HOME_PORTS;
  for (let slot = 1; slot <= slots; slot++) {
    const port = operator + step * slot;
    if (used.has(port) || used.has(port + 1)) continue;
    if (!(await free(port)) || !(await free(port + 1))) continue;
    return { port, voice: voiceBase + voiceStep * (slot - 1) };
  }
  throw new Error('No free port was left for another Cardea here.');
}

/** The page a new install's setup opens at. */
function setupPage(address: string): string {
  return `${address.replace(/\/$/, '')}${SETUP_WIZARD_PATH}`;
}

/** Makes a new Cardea for the organisation `name` and starts it where this machine can. */
export async function addOrganisation(input: string, deps: NewHomeDeps): Promise<NewHome> {
  const name = installName(input);
  if (name === undefined) throw new Error('Give the organisation a name.');
  const home = resolveHome({ flag: newHomeFolder(deps.home, name), env: {} });
  const prepared = await deps.prepare(home);
  if (!prepared.ok) throw new Error(prepared.reason);

  const kind = (await deps.where?.serviceState(deps.home).catch(() => null))?.kind;
  if (deps.where !== undefined && kind !== undefined) {
    try {
      await deps.where.installService(home, kind, { fresh: true });
      const port = await deps.where.servicePort(home);
      if (port !== undefined && port !== deps.ownPort) {
        const address = localAddress(port);
        deps.list.remember({ name, address });
        const until = Date.now() + (deps.readyMs ?? READY_MS);
        do {
          if ((await deps.answers(home)) !== undefined)
            return { state: 'ready', name, address, page: setupPage(address) };
          await sleep(500);
        } while (Date.now() < until);
        return { state: 'slow', name, address, page: setupPage(address) };
      }
    } catch {
      // Falls through to the command; the half-made service is taken away.
    }
    await deps.where.removeService(home).catch(() => undefined);
  }
  const { port, voice } = await handPorts(deps.ownPort, deps.list.read(), deps.portFree ?? portFree);
  const address = localAddress(port);
  deps.list.remember({ name, address });
  return {
    state: 'terminal',
    name,
    address,
    page: setupPage(address),
    command: `CARDEA_HOME=${quoted(home)} CARDEA_PORT=${port} CARDEA_PUBLIC_DEFAULT_PORT=${port + 1} CARDEA_VOICE_PORT_BASE=${voice} cardea start`,
  };
}
