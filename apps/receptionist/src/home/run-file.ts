// Where the running service of an instance home is reached (PANT-2407). `cardea start` writes this
// private file once its operator listener is up and deletes it when it stops, so a CLI command that
// changes something the service holds in memory (removing a receptionist with a call in progress)
// can ask the service first. It holds a process id and a loopback address, never a credential.
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { readPrivateFile, writePrivateFile } from './private-file.js';
import type { HomePath } from './resolve.js';

export const RUN_FILE = 'service.json';
/**
 * What only newer versions know about the running service, with its process id. An update is run by the version
 * it replaces, and versions up to 0.1.0-dev.28 refuse a `service.json` with a field they do not know: they would
 * find no service, and put a healthy new version away (PANT-3632). So nothing is ever added to that file.
 */
export const RUN_EXTRA_FILE = 'service-extra.json';

const loopbackUrl = z.string().regex(/^http:\/\/(\[[0-9a-fA-F:.]+\]|[A-Za-z0-9.-]+):\d{1,5}$/);

const runFileSchema = z.object({
  pid: z.number().int().positive(),
  operator_url: loopbackUrl,
  public_url: loopbackUrl.optional(),
});

const extraSchema = z.object({
  pid: z.number().int().positive(),
  /** The service restarts by itself on a program scripts/install put in its place (PANT-3605). */
  restarts_on_install: z.boolean(),
});

export interface RunningService {
  pid: number;
  /** The operator listener, as this machine reaches it. */
  operatorUrl: string;
  /** The public listener on this machine, when it is on. */
  publicUrl?: string;
  /** It restarts by itself on a new install, so the installer leaves it to do so. */
  restartsOnInstall?: boolean;
}

/** A listener bound to every address is reached on loopback. */
function reachable(url: string): string {
  return url.replace('//0.0.0.0:', '//127.0.0.1:').replace('//[::]:', '//[::1]:');
}

export function writeRunFile(home: HomePath, service: RunningService): void {
  const body = {
    pid: service.pid,
    operator_url: reachable(service.operatorUrl),
    ...(service.publicUrl === undefined ? {} : { public_url: reachable(service.publicUrl) }),
  };
  const extra = { pid: service.pid, restarts_on_install: service.restartsOnInstall === true };
  writePrivateFile(home, RUN_EXTRA_FILE, `${JSON.stringify(extraSchema.parse(extra))}\n`);
  writePrivateFile(home, RUN_FILE, `${JSON.stringify(runFileSchema.parse(body))}\n`);
}

/** Deletes the file when it is still this process's own. */
export function removeRunFile(home: HomePath, pid: number): void {
  try {
    if (readRunFile(home)?.pid === pid)
      for (const file of [RUN_FILE, RUN_EXTRA_FILE]) rmSync(join(home, file), { force: true });
  } catch {
    // A home that is gone has no file to delete.
  }
}

function readRunFile(home: HomePath): RunningService | undefined {
  let text: string | undefined;
  try {
    text = readPrivateFile(home, RUN_FILE);
  } catch {
    return undefined;
  }
  if (text === undefined) return undefined;
  try {
    const parsed = runFileSchema.parse(JSON.parse(text));
    return {
      pid: parsed.pid,
      operatorUrl: parsed.operator_url,
      ...(parsed.public_url === undefined ? {} : { publicUrl: parsed.public_url }),
      ...(restartsOnInstall(home, parsed.pid) ? { restartsOnInstall: true } : {}),
    };
  } catch {
    return undefined;
  }
}

/** Whether the service with `pid` said it restarts by itself on a new install. */
function restartsOnInstall(home: HomePath, pid: number): boolean {
  try {
    const extra = extraSchema.parse(JSON.parse(readPrivateFile(home, RUN_EXTRA_FILE) ?? ''));
    return extra.pid === pid && extra.restarts_on_install;
  } catch {
    return false;
  }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: the process exists and belongs to someone else.
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** The service that says it runs on this home, when its process is still there; a file left by one that died is ignored. */
export function runningService(home: HomePath): RunningService | undefined {
  const found = readRunFile(home);
  return found !== undefined && alive(found.pid) ? found : undefined;
}
