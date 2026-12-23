// `cardea update apply` (PANT-3318): fetch the newest release, refuse it unless it is verified, build
// it beside the running version, and only then stop, back up the databases, swap, migrate, start and
// wait for the health check. When any step after the stop fails, the old code and the old databases
// both go back: a newer build can upgrade a home so far that the older one no longer opens it.
//
// One update runs at a time (the target's lock). From the stop on, a journal on the target says an
// update is under way: when this process dies there, the next apply finds the journal and puts the old
// version back before it does anything else, so a rerun never reports "newest" over a stopped service.
import type { KeyObject } from 'node:crypto';
import { hostname } from 'node:os';
import type { Quiet } from './quiet.js';
import type { ReleaseSource } from './source.js';
import type { UpdateTarget } from './target.js';
import { verifyRelease } from './verify.js';
import { compareVersions } from './version.js';

export type ApplyOutcome =
  /** The running version is the newest. */
  | 'current'
  /** Another update holds the lock: nothing was done. */
  | 'busy'
  /** The newest release is one an automatic update already failed to install: not tried again. */
  | 'skipped'
  /** The release was not verified: nothing was fetched into place. */
  | 'refused'
  /** Not now: a call is live or a meeting is near. Nothing changed. */
  | 'waiting'
  /** The new version did not build. Nothing stopped. */
  | 'build_failed'
  | 'updated'
  /** A step after the stop failed, or an earlier update was interrupted; the old code and databases are back and answering. */
  | 'rolled_back'
  /** A step failed and putting the old version back failed too: the operator must look. */
  | 'rollback_failed';

export const APPLY_OUTCOMES = [
  'current',
  'busy',
  'skipped',
  'refused',
  'waiting',
  'build_failed',
  'updated',
  'rolled_back',
  'rollback_failed',
] as const satisfies readonly ApplyOutcome[];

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
  /** Asked after the build, right before the stop: nothing stops unless it says quiet. */
  quiet?: () => Promise<Quiet>;
  /** A version not to try again (the one an automatic update last failed to install). */
  skip?: string;
  /**
   * Whether to try again to put back the version an earlier update failed to restore. A person
   * running apply does; the timer does not, so it never restarts a broken install every hour.
   */
  retryFailedRollback?: boolean;
}

/** What the target keeps while an update is between its stop and its end. */
interface Journal {
  from: string;
  to: string;
  state: 'running' | 'rollback_failed';
  reason?: string;
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

function parseJournal(text: string): Journal {
  try {
    const value = JSON.parse(text) as Partial<Journal>;
    if (typeof value.from === 'string' && typeof value.to === 'string') {
      return {
        from: value.from,
        to: value.to,
        state: value.state === 'rollback_failed' ? 'rollback_failed' : 'running',
        ...(typeof value.reason === 'string' ? { reason: value.reason } : {}),
      };
    }
  } catch {
    // Falls through: an unreadable journal is still an update under way.
  }
  return { from: 'the version before', to: 'the new version', state: 'running' };
}

/** The newest release when it is newer than `current`. */
export async function newerRelease(source: ReleaseSource, current: string) {
  const latest = await source.latest();
  if (latest === undefined) return undefined;
  return compareVersions(latest.version, current) > 0 ? latest : undefined;
}

export async function applyUpdate(deps: ApplyDeps): Promise<ApplyResult> {
  const { target } = deps;
  if (!(await lock(target))) {
    const reason = `another update is running on ${target.where}`;
    return { outcome: 'busy', from: deps.current, reason, lines: [`Not now: ${reason}.`] };
  }
  try {
    const journal = await target.readJournal();
    if (journal !== undefined) return await recover(deps, parseJournal(journal));
    return await update(deps);
  } finally {
    await target.unlock().catch(() => undefined);
  }
}

/** True when a process `pid` of this machine runs. */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** Takes the target's lock; one left by a process of this machine that no longer runs is taken over. */
async function lock(target: UpdateTarget): Promise<boolean> {
  const self = `${hostname()} ${process.pid}`;
  const first = await target.lock(self);
  if (first.taken) return true;
  const [host, pid] = first.owner.split(' ');
  if (host !== hostname() || !/^\d+$/.test(pid ?? '') || alive(Number(pid))) return false;
  await target.unlock();
  return (await target.lock(self)).taken;
}

/** Puts back the version of an update that did not end: interrupted, or whose rollback failed. */
async function recover(deps: ApplyDeps, journal: Journal): Promise<ApplyResult> {
  const { from, to } = journal;
  if (journal.state === 'rollback_failed' && deps.retryFailedRollback === false) {
    const reason = `the update from ${from} to ${to} failed and putting ${from} back failed too${journal.reason ? ` (${journal.reason})` : ''}`;
    return {
      outcome: 'rollback_failed',
      from,
      to,
      reason,
      lines: [`Not updating: ${reason}. Run cardea update apply to try putting ${from} back again.`],
    };
  }
  const lines = [
    journal.state === 'running'
      ? `An update from ${from} to ${to} on ${deps.target.where} did not end; putting ${from} back first.`
      : `Trying again to put ${from} back on ${deps.target.where}.`,
  ];
  return rollBack(deps.target, { from, to, reason: journal.reason ?? `the update to ${to} did not end` }, lines);
}

async function update(deps: ApplyDeps): Promise<ApplyResult> {
  const { target } = deps;
  const from = deps.current;
  const lines: string[] = [];
  const release = await newerRelease(deps.source, from);
  if (release === undefined) {
    return { outcome: 'current', from, lines: [`Cardea ${from} is the newest release of ${deps.source.label}.`] };
  }
  const to = release.version;
  if (deps.skip !== undefined && deps.skip === to) {
    const reason = `an automatic update already failed to install ${to}`;
    return {
      outcome: 'skipped',
      from,
      to,
      reason,
      lines: [`Not trying ${to} again: ${reason}. Run cardea update apply to try it yourself.`],
    };
  }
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

  const journal: Journal = { from, to, state: 'running' };
  try {
    await target.writeJournal(JSON.stringify(journal));
  } catch (error) {
    await target.discardStaged().catch(() => undefined);
    return { outcome: 'build_failed', from, to, reason: message(error), lines: [...lines, `${message(error)}.`] };
  }
  let backedUp = false;
  try {
    await target.stop();
    await target.backupData();
    backedUp = true;
    lines.push('Stopped the service and copied every database aside.');
    await target.swap(to);
    await target.migrate(to);
    lines.push(`Migrated the databases for ${to}.`);
    await target.start();
    if (!(await target.healthy())) throw new Error(`${to} did not answer its health check`);
    lines.push(`Cardea ${to} runs and answers its health check on ${target.where}.`);
    await target.finish();
    return { outcome: 'updated', from, to, lines };
  } catch (error) {
    const reason = message(error);
    lines.push(`${reason}; putting ${from} back.`);
    return rollBack(target, { from, to, reason, backedUp }, lines);
  }
}

/**
 * Stops the service, puts back the old code if the swap began and the old databases if they were
 * copied (the target's markers say which), and starts it. On failure the journal stays, marked so.
 */
async function rollBack(
  target: UpdateTarget,
  what: { from: string; to: string; reason: string; backedUp?: boolean },
  lines: string[],
): Promise<ApplyResult> {
  const { from, to, reason } = what;
  try {
    await target.stop().catch(() => undefined);
    await target.restoreCode();
    await target.restoreData();
    await target.start();
    if (!(await target.healthy())) throw new Error(`${from} did not answer its health check after the rollback`);
    await target.finish();
  } catch (rollback) {
    lines.push(`${message(rollback)}.`);
    const failed: Journal = { from, to, state: 'rollback_failed', reason: `${reason}; then ${message(rollback)}` };
    await target.writeJournal(JSON.stringify(failed)).catch(() => undefined);
    lines.push(`The backup in update-backup is kept; cardea update apply tries putting ${from} back again.`);
    return { outcome: 'rollback_failed', from, to, reason: failed.reason, lines };
  }
  lines.push(
    `Cardea ${from} runs again with its own databases${what.backedUp === false ? '' : ', as they were before the update'}.`,
  );
  return { outcome: 'rolled_back', from, to, reason, lines };
}
