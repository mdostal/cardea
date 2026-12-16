// The receiving side of a move (s11-where-it-runs): on the operator's own server, `cardea where
// receive` takes in a receptionist copied there by `where.move`. It creates the instance home, its
// registry and its own operator token when they are missing, then restores the copy the way
// `receptionist restore` does. The copy holds no secret, so the receptionist stays blocked until its
// secrets are typed in on that server and `cardea doctor` passes.
import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import { mkdirPrivate } from '../home/guards.js';
import type { HomePath } from '../home/resolve.js';
import { createOperatorToken, readOperatorToken } from '../home/token.js';
import { restoreReceptionist } from '../lifecycle/backup-restore.js';
import type { AuditActor } from '../log/audit.js';
import type { OperationVia } from '../operations/types.js';
import { INSTANCE_DB, openSystemStore } from '../store/system-store.js';

export type ReceiveResult =
  | {
      ok: true;
      slug: string;
      /** What this run created: the home, the registry and the operator token, where they were missing. */
      created: string[];
      /** The secrets to type in here, as `<adapter>:<name>`; never a value. */
      requiredSecrets: string[];
    }
  | { ok: false; reason: string };

function exists(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
}

function hasToken(home: HomePath): boolean {
  try {
    readOperatorToken(home);
    return true;
  } catch {
    return false;
  }
}

/** Makes `home` an instance home when it is not one yet, then restores the copy at `from` into it. */
export async function receiveReceptionist(
  home: HomePath,
  input: { from: string; via: OperationVia; actor: AuditActor },
): Promise<ReceiveResult> {
  const created: string[] = [];
  if (exists(home)) {
    const stat = lstatSync(home);
    if (!stat.isDirectory() || stat.isSymbolicLink()) return { ok: false, reason: `${home} is not a directory.` };
  } else {
    mkdirPrivate(home);
    created.push('home');
  }
  const registryExisted = exists(join(home, INSTANCE_DB));
  const registry = await openSystemStore(home);
  await registry.close();
  if (!registryExisted) created.push('registry');
  if (!hasToken(home)) {
    createOperatorToken(home);
    created.push('operator token');
  }
  const restored = await restoreReceptionist(home, { from: input.from, via: input.via, actor: input.actor });
  if (!restored.ok) return restored;
  return { ok: true, slug: restored.slug, created, requiredSecrets: [...restored.requiredSecrets] };
}
