// `cardea door …` (PANT-4909, D250, D255): the shared page of all companies on this computer. These commands act
// outside every install, so they are no operations and have no API or MCP form; each is listed in
// operations/exclusions.ts. Trust rules: a company joins only here, at the terminal of the account that owns its
// folder; the code that signs a device in is printed at a terminal only, once; the address and the ports it may take
// are named before anything is published.
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { joinDoor, leaveDoor } from '../../control/ui/door-route.js';
import { createPairing, formatCode, PAIRING_TTL_MS } from '../../control/ui/pairing.js';
import { createDoorAddress, type DoorAddresses } from '../../door/address.js';
import { createCompanies } from '../../door/companies.js';
import { type RunningDoor, serveDoor } from '../../door/serve.js';
import { devicesView } from '../../door/server.js';
import {
  DEFAULT_DOOR_PORT,
  DOOR_UNIT,
  removeDoorService,
  startDoorService,
  stopDoorService,
} from '../../door/service.js';
import { type Company, type DoorStore, doorFolder, openDoorStore } from '../../door/store.js';
import { installName } from '../../home/installs-list.js';
import { type HomePath, resolveHome } from '../../home/resolve.js';
import { runningService } from '../../home/run-file.js';
import { secretsPath, UI_DEVICE_LABEL } from '../../home/token.js';
import type { Logger } from '../../log/logger.js';
import { tailscaleHere } from '../../operator-address/service.js';
import type { TailscaleCommand } from '../../operator-address/tailscale.js';
import { type HostShell, inertShell, localShell } from '../../where/host.js';
import { portFree } from '../../where/port-free.js';
import { cardeaUnitFiles, operatorPortIn, unitHome } from '../../where/service.js';
import type { OperationServices } from '../types.js';
import { addressQr } from './ui-pair.js';

const HOST = '127.0.0.1';
const START_MS = 15_000;

export interface DoorIo {
  env: NodeJS.ProcessEnv;
  /** True when stdout and stdin are a terminal. */
  isTerminal: boolean;
  services: Pick<OperationServices, 'listReceptionists'>;
  write(text: string): void;
  /** Asks at the terminal; the line that was typed. */
  ask?(question: string): Promise<string>;
  /** Test seams. */
  shell?: HostShell;
  tailscale?: TailscaleCommand;
  startMs?: number;
  logger?: Logger;
}

function storeOf(io: DoorIo): DoorStore {
  const folder = doorFolder(io.env);
  if (folder === undefined)
    throw new Error('This account has no config folder: set XDG_CONFIG_HOME, or HOME, and try again.');
  return openDoorStore(folder);
}

function portOf(env: NodeJS.ProcessEnv): number {
  const port = Number(env.CARDEA_DOOR_PORT ?? DEFAULT_DOOR_PORT);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new Error(`CARDEA_DOOR_PORT is not a port.`);
  return port;
}

const shellOf = (io: DoorIo): HostShell =>
  io.shell ?? (process.env.CARDEA_TEST === '1' ? inertShell() : localShell(io.env));

async function addressesOf(io: DoorIo, store: DoorStore): Promise<DoorAddresses> {
  const command = io.tailscale ?? (await tailscaleHere(store.folder, io.env));
  return createDoorAddress(command, { host: HOST, port: portOf(io.env) });
}

/** The company called `named`: by its folder, its name, or its short number in the address. */
function companyNamed(store: DoorStore, named: string): Company {
  const all = store.companies();
  const path = resolve(named);
  const found = all.filter(
    (one) => one.folder === path || one.tag === named || one.name.toLowerCase() === named.toLowerCase(),
  );
  const [one] = found;
  if (one === undefined) throw new Error(`No company ${JSON.stringify(named)} here. See cardea door list.`);
  if (found.length > 1)
    throw new Error(`Several companies are called ${JSON.stringify(named)}: give the folder of one.`);
  return one;
}

/** Where the service of `home` listens, from what it wrote down or else from its unit file. */
async function addressOf(home: HomePath, shell: HostShell): Promise<string | undefined> {
  const running = runningService(home)?.operatorUrl;
  if (running !== undefined) return running;
  const unit = (await cardeaUnitFiles(shell))?.find(({ text }) => unitHome(text) === home);
  return unit === undefined ? undefined : `http://${HOST}:${operatorPortIn(unit.text)}`;
}

export async function runDoorAdd(folder: string, io: DoorIo): Promise<void> {
  const store = storeOf(io);
  const home = resolveHome({ flag: folder, env: io.env });
  if (!existsSync(secretsPath(home)))
    throw new Error(`${home} is not the folder of a Cardea. Give the folder a company keeps its data in.`);
  if (store.companies().some((one) => one.folder === home)) {
    io.write('This company is there already.\n');
    return;
  }
  const brands = (await io.services.listReceptionists(home)).map(({ brand }) => installName(brand));
  const name = brands.find((brand) => brand !== undefined) ?? basename(home);
  const address = await addressOf(home, shellOf(io));
  const key = randomBytes(32).toString('base64url');
  await joinDoor(home, key);
  const added = store.addCompany({ name, folder: home, key, ...(address === undefined ? {} : { address }) });
  if (added === undefined) throw new Error('This company was added by another command just now.');
  const isUp = await createCompanies(store).up(added);
  io.write(
    `Added ${name}. Every device that is signed in at the shared address sees it from now on.\n` +
      (isUp
        ? ''
        : 'It does not answer yet. Start it, or restart it if it runs an older version of Cardea than this one.\n'),
  );
}

export async function runDoorRemove(named: string, io: DoorIo): Promise<void> {
  const store = storeOf(io);
  const company = companyNamed(store, named);
  // Its own folder first: should this stop in the middle, no device reaches it any more.
  if (existsSync(company.folder)) await leaveDoor(company.folder as HomePath);
  store.dropCompany(company.tag);
  io.write(
    `Removed ${company.name}. Every device that reached it through the shared address is signed out of it.\n` +
      'The company itself, its data and its own address stay as they are.\n',
  );
}

export async function runDoorList(io: DoorIo): Promise<void> {
  const store = storeOf(io);
  const running = runningService(store.folder) !== undefined;
  const list = await createCompanies(store).list();
  const states = { up: 'running', starting: 'not running', down: 'not running' } as const;
  io.write(
    (list.length === 0
      ? 'No company yet. Add one with cardea door add <company folder>.\n'
      : list
          .map(({ tag, name, state }) => `${name}  ${states[state]}  ${store.company(tag)?.folder ?? ''}\n`)
          .join('')) +
      `Shared address: ${store.address()?.url ?? 'none yet; choose one with cardea door address'}\n` +
      (running
        ? 'The shared page is running.\n'
        : 'The shared page is not running. Start it with cardea door start.\n'),
  );
}

export async function runDoorDevices(io: DoorIo): Promise<void> {
  const store = storeOf(io);
  await createCompanies(store).settle();
  const devices = devicesView(store);
  if (devices.length === 0) {
    io.write('No device is signed in. Make a code with cardea door code.\n');
    return;
  }
  for (const one of devices)
    io.write(
      one.owed.length === 0
        ? `${one.id}  ${one.label}  last used ${one.last_used_at}\n`
        : `${one.id}  ${one.label}  removed; ${one.owed.join(', ')} will be told as soon as it runs\n`,
    );
}

export async function runDoorDevicesRemove(named: string, io: DoorIo): Promise<void> {
  const store = storeOf(io);
  const found = store.devices().filter((one) => one.id === named || one.label === named);
  const [device] = found;
  if (device === undefined)
    throw new Error(`No device ${JSON.stringify(named)} is signed in. See cardea door devices.`);
  if (found.length > 1) throw new Error(`Several devices are called ${JSON.stringify(named)}: give the number of one.`);
  store.removeDevice(device.id);
  const owed = await createCompanies(store).settle(device.id);
  io.write(
    `Removed ${device.label}. It opens nothing here any more.\n` +
      (owed.length === 0
        ? ''
        : `${owed.join(', ')} did not answer and will be told as soon as it runs. Nobody can use that sign-in meanwhile.\n`),
  );
}

export function runDoorCode(opts: { name?: string }, io: DoorIo): void {
  if (!io.isTerminal)
    throw new Error(
      'Refusing to print a code: standard output is not a terminal, so the code could end up in a file or a log.',
    );
  if (opts.name !== undefined && !UI_DEVICE_LABEL.test(opts.name))
    throw new Error('--name must be 1 to 64 printable characters.');
  const store = storeOf(io);
  const running = runningService(store.folder);
  const url = store.address()?.url;
  const page = url === undefined ? `http://${HOST}:${portOf(io.env)}/ui/` : `${url}/ui/`;
  const qr = url === undefined ? undefined : addressQr(page);
  const code = createPairing(store.folder, { receptionists: [], name: opts.name ?? null });
  io.write(
    `Open ${page} on the new device and type this code:\n\n    ${formatCode(code)}\n\n` +
      `It works once, within ${PAIRING_TTL_MS / 60_000} minutes, for all your companies.\n` +
      'On an iPhone, add the page to the home screen first and type the code in the app that opens from there.\n' +
      (url === undefined
        ? 'That address works on this computer only. For other devices, choose one with cardea door address.\n'
        : '') +
      (running === undefined ? 'The shared page is not running yet: start it with cardea door start.\n' : '') +
      (qr === undefined ? '' : `\nThe address alone, to scan:\n\n${qr}\n`),
  );
}

export async function runDoorAddress(opts: { port?: string; yes?: boolean }, io: DoorIo): Promise<void> {
  const store = storeOf(io);
  const asked = opts.port === undefined ? undefined : Number(opts.port);
  if (asked !== undefined && (!Number.isInteger(asked) || asked < 1 || asked > 65_535))
    throw new Error(`Not a port: ${opts.port}`);
  const addresses = await addressesOf(io, store);
  const kept = store.address();
  if (kept !== undefined) {
    if (asked !== undefined && asked !== kept.port)
      throw new Error(
        `The address is ${kept.url} and does not move: the icons and sign-ins of your devices belong to it.`,
      );
    await addresses.publish(kept);
    io.write(`${kept.url}/ui/\n`);
    return;
  }
  const chosen = await addresses.choose(asked);
  io.write(
    `The page of all your companies will be at ${chosen.url}/ui/, for your own devices in Tailscale only.\n` +
      (asked === undefined && chosen.port !== 443
        ? `The usual port, 443, is taken by something else on this computer, so it takes the next free one, ${chosen.port}.\n`
        : '') +
      'Icons and sign-ins belong to this address, so it is meant to last. The name of this computer appears in public certificate logs.\n',
  );
  if (opts.yes !== true) {
    if (!io.isTerminal || io.ask === undefined)
      throw new Error('Nothing was changed. Run it at a terminal, or add --yes.');
    if (!/^y(es)?$/i.test((await io.ask('Take this address? (yes/no) ')).trim())) {
      io.write('Nothing was changed.\n');
      return;
    }
  }
  await addresses.publish(chosen);
  store.setAddress(chosen);
  io.write(
    `${chosen.url}/ui/ is yours.` +
      (runningService(store.folder) === undefined ? ' Start the page with cardea door start.\n' : '\n'),
  );
}

export async function runDoorStart(io: DoorIo): Promise<void> {
  const store = storeOf(io);
  if (store.companies().length === 0) throw new Error('No company yet. Add one with cardea door add <company folder>.');
  const kept = store.address();
  // Asked before the service is written, so the person reads why; the service asks again each time it starts.
  if (kept !== undefined) await (await addressesOf(io, store)).check(kept);
  const port = portOf(io.env);
  if (runningService(store.folder) === undefined && !(await portFree(port)))
    throw new Error(`Port ${port} of this computer is taken by another program. Set CARDEA_DOOR_PORT to a free one.`);
  const xdg = io.env.XDG_CONFIG_HOME;
  const notes = await startDoorService(shellOf(io), {
    node: process.execPath,
    cli: fileURLToPath(new URL('../../cli/main.js', import.meta.url)),
    port,
    ...(xdg === undefined || xdg === '' ? {} : { configFolder: xdg }),
  });
  const page = `${kept?.url ?? `http://${HOST}:${port}`}/ui/`;
  if (!(await answers(`http://${HOST}:${port}/health`, io.startMs ?? START_MS)))
    throw new Error(`The service was started but does not answer. See journalctl --user -u ${DOOR_UNIT}.`);
  io.write(
    [
      `The page of all your companies is at ${page}`,
      ...(kept === undefined
        ? ['On this computer only. For other devices, choose an address with cardea door address.']
        : []),
      'Sign a device in with cardea door code.',
      ...notes,
      '',
    ].join('\n'),
  );
}

async function answers(url: string, ms: number): Promise<boolean> {
  for (const end = Date.now() + ms; ; await new Promise((done) => setTimeout(done, 250))) {
    try {
      if ((await fetch(url, { signal: AbortSignal.timeout(1000) })).ok) return true;
    } catch {
      // Not there yet.
    }
    if (Date.now() >= end) return false;
  }
}

export async function runDoorStop(optsOrIo: { forGood?: boolean } | DoorIo, maybeIo?: DoorIo): Promise<void> {
  const isIo = (value: { forGood?: boolean } | DoorIo): value is DoorIo => 'env' in value && 'write' in value;
  const opts = isIo(optsOrIo) ? {} : optsOrIo;
  const io = isIo(optsOrIo) ? optsOrIo : (maybeIo as DoorIo);
  if (opts.forGood !== true) {
    const stopped = await stopDoorService(shellOf(io));
    io.write(
      stopped
        ? 'The shared page is stopped and stays so. Its address, companies and devices are kept, and each company still opens at its own address.\n'
        : 'The shared page is not set up as a service here.\n',
    );
    return;
  }
  const store = storeOf(io);
  const removedService = await removeDoorService(shellOf(io));
  const companies = store.companies();
  for (const one of companies) {
    if (existsSync(one.folder)) await leaveDoor(one.folder as HomePath);
    store.dropCompany(one.tag);
  }
  store.clearDevices();
  const kept = store.address();
  let unpublished = false;
  if (kept !== undefined) {
    unpublished = await (await addressesOf(io, store)).unpublish(kept);
    store.clearAddress();
  }
  io.write(
    [
      removedService ? 'The shared page is stopped and its service has been removed.' : 'The shared page is cleared.',
      companies.length === 0
        ? 'No companies were joined.'
        : `Every session it opened in ${companies.map((one) => one.name).join(', ')} has ended.`,
      ...(kept === undefined
        ? []
        : [
            unpublished
              ? `Its address (${kept.url}) has been given back.`
              : `Its address (${kept.url}) was no longer pointing here and has been forgotten.`,
          ]),
      'Each company, its data and its own address work as before.',
      '',
    ].join('\n'),
  );
}

export type { RunningDoor };

/** The service itself: runs until it is closed. It does not start while Funnel is on for its address. */
export async function runDoorServe(io: DoorIo): Promise<RunningDoor> {
  return serveDoor(io);
}
