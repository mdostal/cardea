// The install as a whole on this machine (PANT-2886): packing it to move somewhere else, unpacking one here, and
// saying that this copy answers from now on. Around the files (lifecycle/install-pack.ts) this stops the service
// first, so nothing is written meanwhile, and starts it again after, also when this command is killed or its terminal
// is closed (PANT-4262). A copy made with `keep` stops nothing: every database is copied whole while it is in use.

import { existsSync } from 'node:fs';
import { INSTALL_SCOPE, type Registry } from '@cardea/conversation';
import { askService } from '../home/ask-service.js';
import { mkdirPrivate } from '../home/guards.js';
import type { HomePath } from '../home/resolve.js';
import { runningService } from '../home/run-file.js';
import { createOperatorToken, readOperatorToken } from '../home/token.js';
import {
  InstallMoveError,
  type KeyName,
  keyNames,
  packInstall,
  readPack,
  type Unpacked,
  unpackInstall,
} from '../lifecycle/install-pack.js';
import type { ChangeBy } from '../operations/types.js';
import { ARRIVED_KEYS, answerHere, heldNumbers, movedAway, parkInstall } from '../settings/standing.js';
import { openSystemStore } from '../store/system-store.js';
import type { HostShell } from './host.js';
import { resolveServiceNames } from './service.js';

const STOP_MS = 30_000;

export interface WholeInstallDeps {
  local: HostShell;
  adapters?: Registry;
  holdsKey?(home: HomePath, key: { slug: string; adapterId: string; name: string }): Promise<boolean>;
  /** Points every number of the install at its public address. */
  repoint?(home: HomePath): Promise<{ connected: number; refused: number }>;
  liveCalls?(home: HomePath): Promise<number>;
  running?(home: HomePath): boolean;
}

export interface Standing {
  /** When this install stopped answering because it moved; null while it answers. */
  moved: string | null;
  /** Receptionists whose numbers wait for `cardea where answer`. */
  held: string[];
  /** Keys the install had where it came from and does not hold here. */
  keys: KeyName[];
}

export function createWholeInstall(deps: WholeInstallDeps) {
  const running = deps.running ?? ((home: HomePath) => runningService(home) !== undefined);
  const liveCalls = deps.liveCalls ?? askLive;
  // Each home on the machine has its own service (PANT-3662); this stops and starts only this home's.
  const unit = async (home: HomePath, verb: string) =>
    deps.local.run(['systemctl', '--user', verb, (await resolveServiceNames(deps.local, home)).unit]);
  const isService = async (home: HomePath) => (await unit(home, 'is-active')).stdout.trim() === 'active';

  /**
   * A small service of its own that starts Cardea again as soon as this command is gone, however it ended. It is made
   * before Cardea stops, and it does nothing more where Cardea already runs again.
   */
  async function startsAgain(home: HomePath): Promise<void> {
    const { unit: name } = await resolveServiceNames(deps.local, home);
    if (!/^[\w.@-]+$/.test(name)) throw new InstallMoveError(`Nothing was stopped: ${name} is not a service name.`);
    // Written out, with no `$`: systemd would fill those in itself.
    const wait = `while kill -0 ${process.pid} 2>/dev/null; do sleep 1; done; exec systemctl --user start ${name}`;
    const made = await deps.local.run([
      'systemd-run',
      '--user',
      '--collect',
      '--quiet',
      `--unit=${name.replace(/\.service$/, '')}-starts-again-${process.pid}-${Date.now()}`,
      ...['sh', '-c', wait],
    ]);
    if (made.code !== 0) {
      throw new InstallMoveError(
        'Nothing was stopped: this machine cannot make sure that Cardea starts again after it.',
      );
    }
  }

  /** Runs `work` with Cardea stopped, and starts the service again when it ran. */
  async function whileStopped<T>(home: HomePath, work: () => Promise<T>): Promise<T> {
    const service = await isService(home);
    if (running(home)) {
      if (!service) {
        throw new InstallMoveError('Cardea runs here outside its service. Stop it first (Ctrl+C where it runs).');
      }
      const live = await liveCalls(home);
      if (live > 0) throw new InstallMoveError(`Not now: ${live} call${live === 1 ? ' is' : 's are'} live.`);
    }
    if (service) {
      await startsAgain(home);
      const stopped = await unit(home, 'stop');
      for (let left = STOP_MS; running(home) && left > 0; left -= 100) await new Promise((r) => setTimeout(r, 100));
      if (stopped.code !== 0 || running(home)) {
        await unit(home, 'start');
        throw new InstallMoveError('Cardea did not stop, so nothing was changed.');
      }
    }
    try {
      return await work();
    } finally {
      if (service) await unit(home, 'start');
    }
  }

  async function standing(home: HomePath): Promise<Standing> {
    const system = await openSystemStore(home);
    try {
      const stored = await system.installSettings();
      const rows = await system.listReceptionists();
      const held = heldNumbers(stored);
      const arrived = keyNames.safeParse(parsed(stored[ARRIVED_KEYS]));
      const keys: KeyName[] = [];
      for (const key of arrived.success ? arrived.data : []) {
        const known = key.receptionist === INSTALL_SCOPE || rows.some((one) => one.slug === key.receptionist);
        if (!known || deps.holdsKey === undefined) continue;
        const have = await deps.holdsKey(home, { slug: key.receptionist, adapterId: key.adapter, name: key.name });
        if (!have) keys.push(key);
      }
      return {
        moved: movedAway(stored) ?? null,
        held: rows.filter((row) => held.has(row.id)).map((row) => row.slug),
        keys,
      };
    } finally {
      await system.close();
    }
  }

  return {
    standing,
    /** `keep`: this install goes on answering and the copy leaves the numbers alone. */
    async pack(home: HomePath, input: { to: string; keep: boolean }, by: ChangeBy) {
      const copy = () =>
        packInstall(home, {
          to: input.to,
          moved: !input.keep,
          via: by.via,
          ...(deps.adapters === undefined ? {} : { registry: deps.adapters }),
          holdsKey: async (key) => (await deps.holdsKey?.(home, key)) === true,
        });
      if (input.keep) return copy();
      const before = await standing(home);
      return whileStopped(home, async () => {
        const done = await copy();
        // Only now: a move that is cut short before this leaves an install that answers when it starts again.
        if (before.moved === null) await parkInstall(home, new Date().toISOString(), by.via);
        return done;
      });
    },
    async unpack(home: HomePath, input: { from: string }, by: ChangeBy): Promise<Unpacked> {
      // Said before the service stops: a wrong folder costs no downtime.
      if (by.via === 'cli') readPack(input.from);
      if (!existsSync(home)) mkdirPrivate(home);
      return whileStopped(home, async () => {
        const done = await unpackInstall(home, { from: input.from, via: by.via, actor: by.actor });
        try {
          readOperatorToken(home);
        } catch {
          createOperatorToken(home);
        }
        return done;
      });
    },
    async answer(home: HomePath, by: ChangeBy) {
      const done = await answerHere(home, by.via);
      // A start connects every number; without a service that is done here.
      const restarted = (await isService(home)) && (await unit(home, 'restart')).code === 0;
      const numbers = restarted ? undefined : await deps.repoint?.(home);
      return { ...done, restarted, ...(numbers === undefined ? {} : { numbers }) };
    },
  };
}

function parsed(text: string | undefined): unknown {
  try {
    return JSON.parse(text || '[]');
  } catch {
    return [];
  }
}

/** Live calls of every receptionist, asked of the running service. */
async function askLive(home: HomePath): Promise<number> {
  const system = await openSystemStore(home);
  const slugs = (await system.listReceptionists().finally(() => system.close())).map((row) => row.slug);
  let live = 0;
  for (const slug of slugs) {
    const answer = await askService(home, 'calls.live.list', { slug }, 5000);
    if (answer?.ok) live += Array.isArray(answer.data.sessions) ? answer.data.sessions.length : 0;
  }
  return live;
}
