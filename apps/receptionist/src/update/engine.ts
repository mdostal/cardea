// `cardea update apply` (PANT-3318): fetch the newest release, refuse it unless it is verified, build
// it beside the running version, and only then stop, back up the databases, swap, migrate, start and
// wait for the health check. When any step after the stop fails, the old code and the old databases
// both go back: a newer build can upgrade a home so far that the older one no longer opens it.
import type { KeyObject } from 'node:crypto';
import type { Quiet } from './quiet.js';
import type { ReleaseSource } from './source.js';
import type { UpdateTarget } from './target.js';
import { verifyRelease } from './verify.js';
import { compareVersions } from './version.js';

export type ApplyOutcome =
  /** The running version is the newest. */
  | 'current'
  /** The release was not verified: nothing was fetched into place. */
  | 'refused'
  /** Not now: a call is live or a meeting is near. Nothing changed. */
  | 'waiting'
  /** The new version did not build. Nothing stopped. */
  | 'build_failed'
  | 'updated'
  /** A step after the stop failed; the old code and databases are back and answering. */
  | 'rolled_back'
  /** A step failed and putting the old version back failed too: the operator must look. */
  | 'rollback_failed';

export interface ApplyResult {
  outcome: ApplyOutcome;
  from: string;
  to?: string;
  reason?: string;
  lines: string[];
}

export interface ApplyDeps {
  current: string;
  source: ReleaseSource;
  keys: readonly KeyObject[];
  target: UpdateTarget;
  /** Asked after the build and before the stop; an automatic update passes it, a person may not. */
  quiet?: () => Promise<Quiet>;
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** The newest release when it is newer than `current`. */
export async function newerRelease(source: ReleaseSource, current: string) {
  const latest = await source.latest();
  if (latest === undefined) return undefined;
  return compareVersions(latest.version, current) > 0 ? latest : undefined;
}

export async function applyUpdate(deps: ApplyDeps): Promise<ApplyResult> {
  const { target } = deps;
  const from = deps.current;
  const lines: string[] = [];
  const release = await newerRelease(deps.source, from);
  if (release === undefined) {
    return { outcome: 'current', from, lines: [`Cardea ${from} is the newest release of ${deps.source.label}.`] };
  }
  const to = release.version;
  const { archive, signature } = await release.download();
  const verdict = verifyRelease({ version: to, archive, signature }, deps.keys);
  if (!verdict.ok) {
    return { outcome: 'refused', from, to, reason: verdict.reason, lines: [`Refused ${to}: ${verdict.reason}.`] };
  }
  lines.push(`Release ${to} from ${deps.source.label} is signed by a trusted key.`);

  try {
    await target.stage(archive, to);
  } catch (error) {
    await target.discardStaged().catch(() => undefined);
    return { outcome: 'build_failed', from, to, reason: message(error), lines: [...lines, `${message(error)}.`] };
  }
  lines.push(`Built ${to} beside ${from} on ${target.where}.`);

  if (deps.quiet !== undefined) {
    const quiet = await deps.quiet();
    if (!quiet.quiet) {
      await target.discardStaged().catch(() => undefined);
      return {
        outcome: 'waiting',
        from,
        to,
        reason: quiet.reason,
        lines: [...lines, `Not restarting: ${quiet.reason}.`],
      };
    }
  }

  const done = { stopped: false, backedUp: false, swapped: false };
  try {
    await target.stop();
    done.stopped = true;
    await target.backupData();
    done.backedUp = true;
    lines.push('Stopped the service and copied every database aside.');
    await target.swap(to);
    done.swapped = true;
    await target.migrate(to);
    lines.push(`Migrated the databases for ${to}.`);
    await target.start();
    if (!(await target.healthy())) throw new Error(`${to} did not answer its health check`);
    lines.push(`Cardea ${to} runs and answers its health check on ${target.where}.`);
    return { outcome: 'updated', from, to, lines };
  } catch (error) {
    const reason = message(error);
    lines.push(`${reason}; putting ${from} back.`);
    try {
      await target.stop().catch(() => undefined);
      if (done.swapped) await target.restoreCode();
      if (done.backedUp) await target.restoreData();
      await target.start();
      if (!(await target.healthy())) throw new Error(`${from} did not answer its health check after the rollback`);
    } catch (rollback) {
      lines.push(`${message(rollback)}.`);
      return { outcome: 'rollback_failed', from, to, reason: `${reason}; then ${message(rollback)}`, lines };
    }
    lines.push(
      `Cardea ${from} runs again with its own databases${done.backedUp ? ', as they were before the update' : ''}.`,
    );
    return { outcome: 'rolled_back', from, to, reason, lines };
  }
}
