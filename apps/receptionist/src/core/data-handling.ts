// Opens one receptionist's stored data for erasing, exporting and the retention sweep
// (m5-forget-export-retention), over the same adapters its conversations use, and runs the sweep while
// the service runs: once at start and then every day.
import type { AdapterDescriptor, MemoryCapability, Registry } from '@cardea/conversation';
import { PHONE_TWILIO_ID } from '../adapters/channel/phone-twilio/adapter.js';
import { MEMORY_BUILTIN_ID, memoryBuiltin } from '../adapters/memory/builtin/index.js';
import { countForErase, type DataScope, erasePerson } from '../data-handling/erase.js';
import { exportKnowledge } from '../data-handling/export.js';
import type { ErasersByChannel } from '../data-handling/recordings.js';
import { sweep } from '../data-handling/retention.js';
import { type DataHandlingAccess, DataHandlingRefusal } from '../data-handling/types.js';
import type { HomePath } from '../home/resolve.js';
import type { Logger } from '../log/logger.js';
import { storedRecorder } from '../phone/stored.js';
import { retentionOf } from '../settings/schema.js';
import { readSettings, receptionistSettings } from '../settings/service.js';
import { ensureContactSalt } from '../store/contact-salt.js';
import { containedReceptionistDir, type Slug } from '../store/slug.js';
import { storeForScopeStorage } from '../store/storage.js';
import type { HomeRuntime } from './adapters.js';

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
    const recorder =
      deps.erasers === undefined ? await storedRecorder({ slug, runtime, registry: deps.registry }) : undefined;
    const scope: DataScope = {
      db,
      receptionistId: row.id,
      dir: dir.dir,
      adapterId: usesOwn ? MEMORY_BUILTIN_ID : selected.adapterId,
      memory: usesOwn ? builtin : (selected.instance as MemoryCapability),
      ownGraph: usesOwn,
      salt: await ensureContactSalt(db),
      erasers: deps.erasers ?? ((channelId) => (channelId === PHONE_TWILIO_ID ? recorder : undefined)),
      now: deps.now ?? (() => new Date()),
    };
    const stores = [
      { adapterId: scope.adapterId, memory: scope.memory },
      ...(usesOwn ? [] : [{ adapterId: MEMORY_BUILTIN_ID, memory: builtin }]),
    ];
    return {
      count: async (person) => ({ ...(await countForErase(scope, person)), adapter: scope.adapterId }),
      forget: (person, by) => erasePerson(scope, person, by),
      exportKnowledge: (input) => exportKnowledge(home, scope, stores, input),
      retention: async (opts, by) => sweep(scope, retentionOf((await readSettings(db)).document), opts, by),
      close: () => runtime.close(),
    };
  } catch (error) {
    await runtime.close();
    throw error;
  }
}

/** True when a receptionist's stored settings set a retention period. Throws when they cannot be read. */
export async function hasRetentionPeriod(home: HomePath, slug: Slug): Promise<boolean> {
  const read = await receptionistSettings(home, slug);
  if (!read.ok) throw new Error(read.reason);
  return Object.values(retentionOf(read.settings.document)).some((days) => days !== null);
}

const DAY_MS = 86_400_000;

export interface RetentionSchedule {
  /** Resolves when the sweep in progress, if any, has ended; none starts afterwards. */
  stop(): Promise<void>;
}

/**
 * Sweeps every ready receptionist at once and then every day. One that fails is logged and the others go on.
 * A receptionist with no period set keeps everything, so its adapters are not opened.
 */
export function startRetention(opts: {
  receptionists(): Promise<readonly { slug: string; state: string }[]>;
  /** True when the receptionist has a retention period set. */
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
          const { transcripts, recordings, contacts } = await access.retention(
            { dryRun: false },
            { actor: 'system', via: 'cli' },
          );
          if (transcripts.calls + recordings.deleted + contacts.people > 0) {
            opts.log.info(
              {
                receptionist: slug,
                transcripts: transcripts.calls,
                recordings: recordings.deleted,
                contacts: contacts.people,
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
