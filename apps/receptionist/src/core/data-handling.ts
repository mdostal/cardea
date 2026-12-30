// Opens one receptionist's stored data for erasing, exporting and the retention sweep
// (m5-forget-export-retention), over the same adapters its conversations use, and runs the sweep while
// the service runs: once at start and then every day.
import type { AdapterDescriptor, MemoryCapability, Registry } from '@cardea/conversation';
import { MEMORY_BUILTIN_ID, memoryBuiltin } from '../adapters/memory/builtin/index.js';
import { createCardQueue } from '../calls/card-queue.js';
import { countForErase, type DataScope, erasePerson } from '../data-handling/erase.js';
import { exportKnowledge } from '../data-handling/export.js';
import { eraseUnfinished } from '../data-handling/pending.js';
import type { ErasersByChannel } from '../data-handling/recordings.js';
import { sweep } from '../data-handling/retention.js';
import { type DataHandlingAccess, DataHandlingRefusal } from '../data-handling/types.js';
import type { HomePath } from '../home/resolve.js';
import type { Logger } from '../log/logger.js';
import { countPastMeetings } from '../meetings/store.js';
import { storedRecorders } from '../phone/recorders.js';
import { meetingsOf, retentionOf } from '../settings/schema.js';
import { readSettings } from '../settings/service.js';
import { ensureContactSalt } from '../store/contact-salt.js';
import { readReceptionistFile } from '../store/receptionist-store.js';
import { containedReceptionistDir, type Slug } from '../store/slug.js';
import { storeForScopeStorage } from '../store/storage.js';
import type { HomeRuntime } from './adapters.js';

const DAY_MS = 86_400_000;

export interface DataHandlingDeps {
  open(home: HomePath): HomeRuntime;
  registry: Registry;
  /** Test seams. */
  now?: () => Date;
  erasers?: ErasersByChannel;
}

export async function openDataHandling(
  deps: DataHandlingDeps,
  home: HomePath,
  slug: Slug,
): Promise<DataHandlingAccess> {
  const runtime = deps.open(home);
  try {
    const row = await runtime.access.receptionist(slug);
    if (row === undefined) throw new DataHandlingRefusal(`No receptionist ${slug}; check cardea receptionist list.`);
    const dir = containedReceptionistDir(home, slug, { mustExist: true });
    if (!dir.ok) throw new DataHandlingRefusal(dir.reason);

    const descriptor =
      (deps.registry.get(MEMORY_BUILTIN_ID) as AdapterDescriptor<'memory'> | undefined) ?? memoryBuiltin;
    const own = await runtime.access.scopeFor(slug, descriptor);
    const db = own.storage === undefined ? undefined : storeForScopeStorage(own.storage);
    if (db === undefined) throw new DataHandlingRefusal(`The database of ${slug} could not be opened.`);

    const chosen = await runtime.choose(slug, 'memory');
    const selected = chosen === null ? undefined : await runtime.resolver.get(slug, 'memory');
    if (selected !== undefined && !selected.ok) {
      throw new DataHandlingRefusal(
        `The memory adapter of ${slug} could not be opened, so nothing was changed. Run cardea doctor.`,
      );
    }
    const usesOwn = selected === undefined || selected.adapterId === MEMORY_BUILTIN_ID;
    const builtin =
      usesOwn && selected !== undefined
        ? (selected.instance as MemoryCapability)
        : ((await descriptor.create(own, descriptor.settingsSchema.parse({}))) as MemoryCapability);
    const erasers = deps.erasers ?? (await storedRecorders({ home, slug, runtime, registry: deps.registry }));
    const scope: DataScope = {
      db,
      receptionistId: row.id,
      dir: dir.dir,
      adapterId: usesOwn ? MEMORY_BUILTIN_ID : selected.adapterId,
      memory: usesOwn ? builtin : (selected.instance as MemoryCapability),
      ownGraph: usesOwn,
      salt: await ensureContactSalt(db),
      erasers,
      now: deps.now ?? (() => new Date()),
    };
    const stores = [
      { adapterId: scope.adapterId, memory: scope.memory },
      ...(usesOwn ? [] : [{ adapterId: MEMORY_BUILTIN_ID, memory: builtin }]),
    ];
    return {
      count: async (person) => ({ ...(await countForErase(scope, person)), adapter: scope.adapterId }),
      forget: (person, by, approvalId) => erasePerson(scope, person, by, approvalId),
      exportKnowledge: (input) => exportKnowledge(home, scope, stores, input),
      async retention(opts, by) {
        const { document } = await readSettings(db);
        const report = await sweep(scope, retentionOf(document), meetingsOf(document).keep_days, opts, by);
        if (opts.dryRun || document.retention?.card_follows_transcripts !== true) return report;
        const cards = createCardQueue({
          store: db,
          receptionistId: row.id,
          memory: scope.memory,
          llm: () => Promise.reject(new Error('taking lines off a card asks no model')),
        });
        const changed = await cards.expire();
        if (changed === 0) return report;
        return {
          ...report,
          notes: [...report.notes, `${changed} caller card(s) lost the lines that came only from deleted transcripts.`],
        };
      },
      close: () => runtime.close(),
    };
  } catch (error) {
    await runtime.close();
    throw error;
  }
}

/**
 * True when a receptionist's stored settings set a retention period, it has a meeting past
 * `meetings.keep_days`, or an erase that stopped half way is still to be finished. Throws when its file cannot be read.
 */
export function hasSomethingToExpire(home: HomePath, slug: Slug, now: Date = new Date()): Promise<boolean> {
  return readReceptionistFile(home, slug, async (store) => {
    const { document } = await readSettings(store);
    if (Object.values(retentionOf(document)).some((days) => days !== null)) return true;
    if (await eraseUnfinished(store)) return true;
    const { keep_days } = meetingsOf(document);
    if (keep_days === null) return false;
    const cutoff = new Date(now.getTime() - keep_days * DAY_MS);
    return (await countPastMeetings(store, cutoff.toISOString())) > 0;
  });
}

export interface RetentionSchedule {
  /** Resolves when the sweep in progress, if any, has ended; none starts afterwards. */
  stop(): Promise<void>;
}

/**
 * Sweeps every ready receptionist at once and then every day. One that fails is logged and the others go on.
 * The adapters of a receptionist with nothing to expire are not opened.
 */
export function startRetention(opts: {
  receptionists(): Promise<readonly { slug: string; state: string }[]>;
  /** True when the receptionist may hold something past its period. */
  expires(slug: Slug): Promise<boolean>;
  open(slug: Slug): Promise<Pick<DataHandlingAccess, 'retention' | 'close'>>;
  log: Pick<Logger, 'info' | 'warn'>;
  everyMs?: number;
}): RetentionSchedule {
  let stopped = false;
  let running: Promise<void> = Promise.resolve();

  const sweepAll = async (): Promise<void> => {
    for (const { slug, state } of await opts.receptionists()) {
      if (stopped) return;
      if (state !== 'ready') continue;
      try {
        if (!(await opts.expires(slug as Slug))) continue;
        const access = await opts.open(slug as Slug);
        try {
          const { transcripts, recordings, contacts, meetings } = await access.retention(
            { dryRun: false },
            { actor: 'system', via: 'cli' },
          );
          if (transcripts.calls + recordings.deleted + contacts.people + meetings.deleted > 0) {
            opts.log.info(
              {
                receptionist: slug,
                transcripts: transcripts.calls,
                recordings: recordings.deleted,
                contacts: contacts.people,
                meetings: meetings.deleted,
              },
              'deleted what was older than the retention period',
            );
          }
        } finally {
          await access.close();
        }
      } catch (error) {
        opts.log.warn({ err: error, receptionist: slug }, 'the retention sweep failed; it runs again tomorrow');
      }
    }
  };
  const next = (): void => {
    running = running.then(sweepAll).catch((error: unknown) => {
      opts.log.warn({ err: error }, 'the retention sweep failed; it runs again tomorrow');
    });
  };
  // From a timer, never in the caller's own turn: a transaction here that interleaves with one of theirs
  // on another connection to the same file would wait for it without letting it finish.
  const first = setTimeout(next, 0);
  const timer = setInterval(next, opts.everyMs ?? DAY_MS);
  first.unref();
  timer.unref();
  return {
    async stop() {
      stopped = true;
      clearTimeout(first);
      clearInterval(timer);
      await running;
    },
  };
}
