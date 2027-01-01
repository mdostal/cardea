// Lightweight entry for `cardea door serve` (PANT-4909, PANT-4911): kept separate from the full CLI wiring so
// the door service stays well under its memory budget without loading Playwright, LiveKit, model SDKs or SQLite.
import { removeRunFile, writeRunFile } from '../home/run-file.js';
import { createLogger, type Logger } from '../log/logger.js';
import type { TailscaleCommand } from '../operator-address/tailscale.js';
import { createDoorServer } from './server.js';
import { DEFAULT_DOOR_PORT } from './service.js';
import { doorFolder, openDoorStore } from './store.js';

const HOST = '127.0.0.1';

export interface DoorServeIo {
  env: NodeJS.ProcessEnv;
  write(text: string): void;
  tailscale?: TailscaleCommand;
  logger?: Logger;
}

export interface RunningDoor {
  url: string;
  close(): Promise<void>;
}

/** The service itself: runs until it is closed. It does not start while Funnel is on for its address. */
export async function serveDoor(io: DoorServeIo): Promise<RunningDoor> {
  const folder = doorFolder(io.env);
  if (folder === undefined)
    throw new Error('This account has no config folder: set XDG_CONFIG_HOME, or HOME, and try again.');
  const port = Number(io.env.CARDEA_DOOR_PORT ?? DEFAULT_DOOR_PORT);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new Error('CARDEA_DOOR_PORT is not a port.');
  const store = openDoorStore(folder);
  const kept = store.address();
  if (kept !== undefined) {
    const [{ tailscaleHere }, { createDoorAddress }] = await Promise.all([
      import('../operator-address/service.js'),
      import('./address.js'),
    ]);
    const command = io.tailscale ?? (await tailscaleHere(store.folder, io.env));
    await createDoorAddress(command, { host: HOST, port }).check(kept);
  }
  const app = createDoorServer({ store, logger: io.logger ?? createLogger() });
  const url = `http://${HOST}:${port}`;
  await app.listen({ host: HOST, port });
  writeRunFile(store.folder, { pid: process.pid, operatorUrl: url });
  io.write(`The shared page listens on ${url}\n`);
  return {
    url,
    async close() {
      removeRunFile(store.folder, process.pid);
      await app.close();
    },
  };
}
