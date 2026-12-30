// `cardea update apply` (PANT-3318): fetch the newest release, refuse it unless it is verified, build
// it beside the running version, and only then stop, back up the databases, swap, migrate, start and
// wait for the health check. When any step after the stop fails, the old code and the old databases
// both go back: a newer build can upgrade a home so far that the older one no longer opens it.
//
// One update runs at a time (the target's lock). From the stop on, a journal on the target says an
// update is under way: when this process dies there, the next apply finds the journal and ends that
// update before it does anything else, so a rerun never reports "newest" over a stopped service.
//
// Ending it never loses what happened since. The journal records when the new version was started
// (from then on it may have taken calls) and when the old databases were put back (from then on the
// old version may have). An update whose new version started and answers is finished forward; old
// databases are put back at most once; whatever a restore replaces is set aside, never deleted; and
// nothing is stopped to end it while a call is live or a meeting is held.
//
// Several homes can run one program folder (PANT-3854): the target then holds them all (group.ts), every
// home is stopped, copied, migrated, started and checked, a rollback brings every one back, and the
// result names the home that did not answer.
import type { KeyObject } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { hostname, uptime } from 'node:os';
import type { Quiet } from './quiet.js';
import type { ReleaseSource } from './source.js';
import { BACKUP_KEEP_DAYS, type UpdateTarget } from './target.js';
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
  /** The home whose service did not answer its health check, when the update held several (PANT-3854). */
  failed?: string;
  lines: string[];
}

export interface ApplyDeps {
  confirmation?: string;
  automatic?: boolean;
  current: string;
  source: ReleaseSource;
  keys: readonly KeyObject[];
  target: UpdateTarget;
  /** Asked after the build, right before the stop: nothing stops unless it says quiet. */
  quiet?: () => Promise<Quiet>;
  /**
   * Asked before ending an interrupted update stops the service: no call live, no meeting held (the
   * meeting window does not apply: the service may be down). Default `quiet`.
   */
  live?: () => Promise<Quiet>;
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
  /** The new version was started (written right before): it may have taken calls since. */
  started?: boolean;
  /** The old databases were put back: the old version may have run on them since. Never again. */
  restored?: boolean;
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
        ...(value.started === true ? { started: true } : {}),
        ...(value.restored === true ? { restored: true } : {}),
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
    // Copies older than BACKUP_KEEP_DAYS hold callers' data no longer needed to undo anything.
    const pruned = await target.prune(BACKUP_KEEP_DAYS).catch(() => [] as string[]);
    const result = await update(deps);
    if (pruned.length > 0) {
      result.lines.push(`Deleted database copies older than ${BACKUP_KEEP_DAYS} days: ${pruned.join(', ')}.`);
    }
    return result;
  } finally {
    await target.unlock().catch(() => undefined);
  }
}

/**
 * Deletes copies older than BACKUP_KEEP_DAYS when no update runs: under the lock, and never while a
 * journal says one did not end. Returns what was deleted.
 */
export async function pruneUpdateCopies(target: UpdateTarget): Promise<string[]> {
  if (!(await lock(target))) return [];
  try {
    if ((await target.readJournal()) !== undefined) return [];
    return await target.prune(BACKUP_KEEP_DAYS);
  } finally {
    await target.unlock().catch(() => undefined);
  }
}

/**
 * Deletes every copy an ended update kept, for when a caller's data is erased. While an update runs
 * or did not end, its copy is still needed to undo it: `pendingKept` is then true.
 */
export async function discardUpdateCopies(target: UpdateTarget): Promise<{ pendingKept: boolean }> {
  if (!(await lock(target))) return { pendingKept: true };
  try {
    return await target.discardBackups();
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

/** This boot of this machine: the kernel's boot id, or else the boot time in seconds as `t<seconds>`. */
export function bootId(): string {
  try {
    const id = readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim();
    if (id !== '') return id;
  } catch {
    // Not Linux.
  }
  return `t${Math.round(Date.now() / 1000 - uptime())}`;
}

/** Whether two boot ids name the same boot; a boot time read twice may differ by a few seconds. */
export function sameBoot(a: string, b: string): boolean {
  if (a.startsWith('t') && b.startsWith('t')) return Math.abs(Number(a.slice(1)) - Number(b.slice(1))) <= 120;
  return a === b;
}

/**
 * Takes the target's lock. One left by a process of this machine that no longer runs, or that ran
 * before the machine restarted (its process id may belong to another process now), is taken over,
 * and only while that owner still holds it: of two processes taking over the same dead lock, one wins.
 */
async function lock(target: UpdateTarget): Promise<boolean> {
  const self = `${hostname()} ${process.pid} ${bootId()}`;
  const first = await target.lock(self);
  if (first.taken) return true;
  const [host, pid, boot] = first.owner.split(' ');
  if (host !== hostname() || !/^\d+$/.test(pid ?? '')) return false;
  const dead = (boot !== undefined && !sameBoot(boot, bootId())) || !alive(Number(pid));
  if (!dead) return false;
  return (await target.takeOver(self, first.owner)).taken;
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
  const { target } = deps;
  // The new version started and may have taken calls: when it answers, the update is finished forward.
  if (
    journal.state === 'running' &&
    journal.started === true &&
    journal.restored !== true &&
    (await target.answers())
  ) {
    await target.finish();
    return {
      outcome: 'updated',
      from,
      to,
      lines: [
        `An update from ${from} to ${to} on ${target.where} did not end; ${to} runs and answers its health check, so it stays.`,
      ],
    };
  }
  // The old databases are back already and the old version answers: only the end was missing.
  if (journal.restored === true && (await target.answers())) {
    await target.finish();
    return {
      outcome: 'rolled_back',
      from,
      to,
      reason: journal.reason ?? `the update to ${to} did not end`,
      lines: [`Cardea ${from} runs again on ${target.where} with its own databases, and answers its health check.`],
    };
  }
  const lines = [
    journal.state === 'running'
      ? `An update from ${from} to ${to} on ${target.where} did not end; putting ${from} back first.`
      : `Trying again to put ${from} back on ${target.where}.`,
  ];
  // Ending it stops the service: never during a call.
  const asked = deps.live ?? deps.quiet;
  if (asked !== undefined) {
    const quiet = await asked();
    if (!quiet.quiet) {
      return {
        outcome: 'waiting',
        from,
        to,
        reason: quiet.reason,
        lines: [...lines, `Not now: ${quiet.reason}. Nothing changed; run cardea update apply again later.`],
      };
    }
    if (quiet.warning !== undefined) lines.push(`Warning: ${quiet.warning}.`);
  }
  return rollBack(target, { ...journal, reason: journal.reason ?? `the update to ${to} did not end` }, lines);
}

/** One line for each home that was off before the update and stays off. */
async function stayedOff(target: UpdateTarget): Promise<string[]> {
  const homes = (await target.leftOff?.().catch(() => [])) ?? [];
  return homes.map((home) => `${home} was switched off before the update: its databases follow, and it stays off.`);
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
  const details = release.details;
  if (details?.confirmation && (deps.automatic || deps.confirmation !== details.confirmation)) {
    const reason = 'Run cardea update check and confirm this release before applying it.';
    return { outcome: 'waiting', from, to, reason, lines: [details.summary, ...details.warnings, reason] };
  }
  if (details && deps.quiet) {
    const quiet = await deps.quiet();
    if (!quiet.quiet) return { outcome: 'waiting', from, to, reason: quiet.reason, lines: [quiet.reason] };
  }
  const { archive, signature } = await release.download();
  const verdict = verifyRelease({ version: to, archive, signature }, deps.keys);
  if (!verdict.ok) {
    return { outcome: 'refused', from, to, reason: verdict.reason, lines: [`Refused ${to}: ${verdict.reason}.`] };
  }
  lines.push(`Release ${to} from ${deps.source.label} is signed by a trusted key.`);
  lines.push(...(target.notes ?? []));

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
    if (quiet.warning !== undefined) lines.push(`Warning: ${quiet.warning}; going on, as you asked.`);
  }

  if (release.enabled && !release.enabled()) {
    await target.discardStaged();
    return { outcome: 'waiting', from, to, lines: ['Updates were switched off.'] };
  }
  const journal: Journal = { from, to, state: 'running' };
  let failed: string | undefined;
  try {
    await target.writeJournal(JSON.stringify(journal));
  } catch (error) {
    await target.discardStaged().catch(() => undefined);
    return { outcome: 'build_failed', from, to, reason: message(error), lines: [...lines, `${message(error)}.`] };
  }
  try {
    await target.stop();
    await target.backupData();
    lines.push(
      target.homes === undefined
        ? 'Stopped the service and copied every database aside.'
        : `Stopped the services of the ${target.homes.length} homes that run this program folder (${target.homes.join(', ')}) and copied every database aside.`,
    );
    await target.swap(to);
    await target.migrate(to);
    lines.push(`Migrated the databases ${target.homes === undefined ? '' : 'of every home '}for ${to}.`);
    // From here the new version may take calls: an interrupted update is finished forward, not undone.
    journal.started = true;
    await target.writeJournal(JSON.stringify(journal));
    await target.start();
    if (!(await target.healthy())) {
      failed = target.unhealthy?.();
      throw new Error(`${to} did not answer its health check${failed === undefined ? '' : ` at ${failed}`}`);
    }
    lines.push(
      target.homes === undefined
        ? `Cardea ${to} runs and answers its health check on ${target.where}.`
        : `Cardea ${to} runs and answers its health check for every home on ${target.where}.`,
    );
    lines.push(...(await stayedOff(target)));
    await target.finish();
    if (details) lines.push(`Updated to ${to}: ${details.summary}`);
    return { outcome: 'updated', from, to, lines };
  } catch (error) {
    const reason = message(error);
    lines.push(`${reason}; putting ${from} back${target.homes === undefined ? '' : ' for every home'}.`);
    const result = await rollBack(target, { ...journal, reason }, lines);
    return failed === undefined ? result : { ...result, failed };
  }
}

/**
 * Stops the service, puts back the old code if the swap began and the old databases if they were
 * copied and not put back already (the target's markers say which), and starts it. The databases a
 * restore replaces are set aside. On failure the journal stays, marked so.
 */
async function rollBack(target: UpdateTarget, journal: Journal, lines: string[]): Promise<ApplyResult> {
  const { from, to } = journal;
  const reason = journal.reason ?? `the update to ${to} did not end`;
  const state: Journal = { ...journal, reason };
  let restored = false;
  try {
    await target.stop().catch(() => undefined);
    await target.restoreCode();
    if (state.restored !== true) {
      const { setAside } = await target.restoreData();
      restored = true;
      state.restored = true;
      if (setAside !== undefined) {
        lines.push(
          `The databases ${to} left are set aside in ${setAside}, not deleted: they may hold calls taken since.`,
        );
      }
      await target.writeJournal(JSON.stringify(state)).catch(() => undefined);
    }
    await target.start();
    if (!(await target.healthy())) {
      const at = target.unhealthy?.();
      throw new Error(
        `${from} did not answer its health check${at === undefined ? '' : ` at ${at}`} after the rollback`,
      );
    }
    lines.push(...(await stayedOff(target)));
    await target.finish();
  } catch (rollback) {
    lines.push(`${message(rollback)}.`);
    const failed: Journal = { ...state, state: 'rollback_failed', reason: `${reason}; then ${message(rollback)}` };
    await target.writeJournal(JSON.stringify(failed)).catch(() => undefined);
    lines.push(
      state.restored === true
        ? `The old databases are back; cardea update apply checks ${from} answers, and starts it again if not.`
        : `The backup in update-backup is kept; cardea update apply tries putting ${from} back again.`,
    );
    return { outcome: 'rollback_failed', from, to, reason: failed.reason, lines };
  }
  lines.push(
    `Cardea ${from} runs again ${target.homes === undefined ? 'with its own databases' : `for every home (${target.homes.join(', ')}), each with its own databases`}${restored ? ', as they were before the update' : ''}.`,
  );
  return { outcome: 'rolled_back', from, to, reason, lines };
}
