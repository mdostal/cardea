// Every home that runs one program folder, updated as one (PANT-3854). "Add an organisation" gives a company a home
// and a service of its own and leaves the program folder shared; an update that replaced the folder under one home
// only would leave the others running old code from memory over a changed folder, on databases not migrated.
//
// The first home's target owns the folder: the lock, the journal, the build, the swap and putting the old code back
// are its alone. Each home has its own service and databases: stop, the copy, the migration, start, the health
// check and putting its databases back run for every home, so a rollback brings all of them back. A step that
// fails names the home it failed for. A home that was switched off stays off (PANT-4304): an update must not start
// the old copy of an install that moved away, which would take its phone number back.
import type { UpdateTarget } from './target.js';

/** One home of the group: its path, for messages, and the steps of its own service and databases. */
export interface GroupHome {
  home: string;
  target: UpdateTarget;
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * The target of `first` (which owns the program folder) and `others` together. With no others it is `first.target`
 * itself, so an install with one home updates as it always did.
 */
export function groupTarget(first: GroupHome, others: readonly GroupHome[]): UpdateTarget {
  if (others.length === 0) return first.target;
  const all = [first, ...others];
  const named = (one: GroupHome, error: unknown) => new Error(`${one.home}: ${message(error)}`);
  /** Runs `step` for each home in turn and stops at the first that fails. */
  const inTurn = async (step: (target: UpdateTarget) => Promise<unknown>) => {
    for (const one of all) {
      try {
        await step(one.target);
      } catch (error) {
        throw named(one, error);
      }
    }
  };
  /** Runs `step` for every home, even after one failed, then throws naming each that failed. */
  const forEach = async <T>(step: (target: UpdateTarget) => Promise<T>): Promise<T[]> => {
    const done: T[] = [];
    const failed: string[] = [];
    for (const one of all) {
      try {
        done.push(await step(one.target));
      } catch (error) {
        failed.push(named(one, error).message);
      }
    }
    if (failed.length > 0) throw new Error(failed.join('; '));
    return done;
  };
  let unhealthy: string | undefined;
  const owner = first.target;
  return {
    where: owner.where,
    homes: all.map((one) => one.home),
    unhealthy: () => unhealthy,
    lock: (who) => owner.lock(who),
    takeOver: (who, expected) => owner.takeOver(who, expected),
    unlock: () => owner.unlock(),
    readJournal: () => owner.readJournal(),
    writeJournal: (text) => owner.writeJournal(text),
    // The others first: the first home's finish lets go of the journal, which says the update is over.
    async finish() {
      for (const one of others) {
        try {
          await one.target.finish();
        } catch (error) {
          throw named(one, error);
        }
      }
      await owner.finish();
    },
    stage: (archive, version) => owner.stage(archive, version),
    discardStaged: () => owner.discardStaged(),
    async stop() {
      await forEach((target) => target.stop());
    },
    backupData: () => inTurn((target) => target.backupData()),
    // The first home's swap moves the folders; another's only follows the image of a container.
    swap: (version) => inTurn((target) => target.swap(version)),
    migrate: (version) => inTurn((target) => target.migrate(version)),
    async start() {
      await forEach((target) => target.start());
    },
    async healthy() {
      unhealthy = undefined;
      for (const one of all) {
        if (!(await one.target.healthy())) {
          unhealthy = one.home;
          return false;
        }
      }
      return true;
    },
    async answers() {
      for (const one of all) if (!(await one.target.answers())) return false;
      return true;
    },
    leftOff: async () => (await forEach(async (target) => (await target.leftOff?.()) ?? [])).flat(),
    async restoreCode() {
      await forEach((target) => target.restoreCode());
    },
    async restoreData() {
      const aside = (await forEach((target) => target.restoreData()))
        .map((one) => one.setAside)
        .filter((one) => one !== undefined);
      return aside.length === 0 ? {} : { setAside: aside.join(', ') };
    },
    async prune(days) {
      return (await forEach((target) => target.prune(days))).flat();
    },
    async discardBackups() {
      const kept = await forEach((target) => target.discardBackups());
      return { pendingKept: kept.some((one) => one.pendingKept) };
    },
  };
}
