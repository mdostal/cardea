// Crashes during receptionist creation and what the next run does about them (B2.11, B2.16): a
// leftover work directory is removed, a failed registry insert is rolled back, and a slug directory
// with no registry row is adopted only when it provably belongs to this instance. Every test uses
// a fresh home under TMPDIR, never the default data directory.

import { createHash } from 'node:crypto';
import {
  chmodSync,
  chownSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  type Stats,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  createReceptionist,
  type FaultPoint,
  type FaultPoints,
  initInstance,
  inspectOrphan,
  ProcessKilled,
} from '../../src/core/init.js';
import type { HomePath } from '../../src/home/resolve.js';
import { ReceptionistStores } from '../../src/store/receptionist-store.js';
import { containedReceptionistDir, parseSlug, type Slug } from '../../src/store/slug.js';
import { openStore } from '../../src/store/sqlite.js';
import { openSystemStore } from '../../src/store/system-store.js';
import { cardea } from '../cli/helpers.js';
import { fakeAccess, OTHER_SID, USER_SID } from '../support/fake-access.js';
import { SECRETS_FILE } from '../support/secrets-file.js';
import { testHomeRoot } from '../support/test-home.js';
import { withoutGetuid } from '../support/without-getuid.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const WORK_DIR = /^\.tmp-[a-z0-9-]+-[0-9a-f]{16}$/;

let savedUmask: number;

beforeEach(() => {
  // The loose default of a shell: private modes must come from the create calls, not from the umask.
  savedUmask = process.umask(0o022);
});

afterEach(() => {
  process.umask(savedUmask);
});

function slug(input: string): Slug {
  const parsed = parseSlug(input);
  if (!parsed.ok) throw new Error(parsed.reason);
  return parsed.slug;
}

const STUDIO = { slug: slug('studio'), brand: 'Example Studio', blurb: 'Design consulting.' };
const PERSONAL = { slug: slug('personal'), brand: 'Example Personal', blurb: 'Personal calendar.' };

/** A home that does not exist yet, inside the per-test scratch directory. */
function cleanHome(name = 'instance'): HomePath {
  return join(testHomeRoot(), name) as HomePath;
}

/**
 * A fault that stops the create order at `point`. Before and after the rename it is the process
 * dying (`ProcessKilled`), so nothing gets to clean up, as after a real crash. At the registry
 * insert it is the insert failing in a process that lives on, which rolls the create back itself.
 */
function crashAt(point: FaultPoint): FaultPoints {
  return {
    hit(at) {
      if (at !== point) return;
      const message = `injected crash at ${point}`;
      throw point === 'at-registry-insert' ? new Error(message) : new ProcessKilled(message);
    },
  };
}

// `init` and `receptionist add` run setup: a script must answer the recording question, and a run
// that created or adopted a receptionist reports the setup notes after it.
const NOTES = ['unavailable: email', 'problems: none'];
const NOTE_LINES = `${NOTES.join('\n')}\n`;

const init = (home: string, input = STUDIO) =>
  cardea(
    { CARDEA_HOME: home },
    'init',
    '--yes',
    '--receptionist',
    input.slug,
    '--brand',
    input.brand,
    '--blurb',
    input.blurb,
    '--no-record-audio',
  );

const add = (home: string, input = PERSONAL) =>
  cardea(
    { CARDEA_HOME: home },
    'receptionist',
    'add',
    input.slug,
    '--yes',
    '--brand',
    input.brand,
    '--blurb',
    input.blurb,
    '--no-record-audio',
  );

/** Every entry under `root`, as a path relative to it. Links are listed and never followed. */
function tree(root: string, rel = ''): string[] {
  return readdirSync(join(root, rel))
    .sort()
    .flatMap((name) => {
      const path = join(rel, name);
      return lstatSync(join(root, path)).isDirectory() ? [path, ...tree(root, path)] : [path];
    });
}

/** Path, kind, mode and content hash of everything in the home. */
function snapshot(home: string): Record<string, string> {
  const entries: Record<string, string> = {};
  for (const rel of tree(home)) {
    const path = join(home, rel);
    const stat = lstatSync(path);
    const mode = (stat.mode & 0o777).toString(8);
    if (stat.isSymbolicLink()) entries[rel] = 'link';
    else if (stat.isDirectory()) entries[rel] = `dir ${mode}`;
    else entries[rel] = `file ${mode} ${createHash('sha256').update(readFileSync(path)).digest('hex')}`;
  }
  return entries;
}

const entriesOf = (home: string): string[] => readdirSync(join(home, 'receptionists')).sort();

const dirOf = (home: string, name: string): string => join(home, 'receptionists', name);

async function registryOf(home: HomePath) {
  const registry = await openSystemStore(home);
  try {
    return {
      instanceId: registry.instanceId,
      rows: await registry.listReceptionists(),
      audit: (await registry.listSystemAudit()).map((entry) => [entry.kind, entry.receptionistId]),
    };
  } finally {
    await registry.close();
  }
}

/** Runs one statement against a receptionist file directly, without going through the registry. */
async function sql<T>(db: string, statement: string): Promise<T[]> {
  const store = await openStore(db);
  try {
    return await store.all<T>(statement);
  } finally {
    await store.close();
  }
}

/** Reads one receptionist file directly. */
async function fileOf(home: string, name: string) {
  const db = join(dirOf(home, name), 'cardea.db');
  const meta = await sql<{ key: string; value: string }>(db, 'select key, value from meta');
  return {
    meta: Object.fromEntries(meta.map((row) => [row.key, row.value])),
    profile: (await sql<{ brand: string; blurb: string }>(db, 'select brand, blurb from profile'))[0],
    audit: await sql<{ kind: string; actor: string }>(db, 'select kind, actor from audit_log order by at, rowid'),
  };
}

/**
 * What `doctor` will look at, asserted at store level: every receptionist the registry lists has a
 * complete directory and opens as that receptionist. With `settled`, the receptionists directory
 * also holds nothing but the registered receptionists (no work directory, no unregistered one).
 */
async function expectNothingHalfMade(home: HomePath, opts: { settled: boolean }): Promise<void> {
  const registry = await openSystemStore(home);
  const stores = new ReceptionistStores(home, registry);
  try {
    const rows = await registry.listReceptionists();
    for (const row of rows) {
      const dir = dirOf(home, row.slug);
      expect(lstatSync(dir).isDirectory(), dir).toBe(true);
      expect(lstatSync(join(dir, 'cardea.db')).isFile(), dir).toBe(true);
      expect(lstatSync(join(dir, SECRETS_FILE)).isFile(), dir).toBe(true);
      expect(lstatSync(join(dir, 'adapters')).isDirectory(), dir).toBe(true);
    }
    expect(await stores.loadAll()).toEqual({ ready: rows.map((row) => row.slug), blocked: [] });
    if (opts.settled) expect(entriesOf(home)).toEqual(rows.map((row) => row.slug).sort());
  } finally {
    await stores.closeAll();
    await registry.close();
  }
}

/** Every directory 0700 and every file 0600 under `dir`. */
function expectPrivate(dir: string): void {
  expect(lstatSync(dir).mode & 0o777, dir).toBe(0o700);
  for (const rel of tree(dir)) {
    const stat = lstatSync(join(dir, rel));
    expect(stat.mode & 0o777, rel).toBe(stat.isDirectory() ? 0o700 : 0o600);
  }
}

/** Copies a receptionist directory and gives the copy the modes Cardea itself would have used. */
function copyPrivate(from: string, to: string): void {
  cpSync(from, to, { recursive: true });
  chmodSync(to, 0o700);
  for (const rel of tree(to)) chmodSync(join(to, rel), lstatSync(join(to, rel)).isDirectory() ? 0o700 : 0o600);
}

/** An empty file with mode 0600, whatever the umask. */
function writeEmptyPrivate(path: string): void {
  writeFileSync(path, '', { mode: 0o600 });
  chmodSync(path, 0o600);
}

function refusal(dir: string, why: string): string {
  return `${dir} already exists but is not in the registry, and Cardea will not adopt it: ${why}. Move it aside or choose another slug.`;
}

/** A home with `studio` registered and `personal` left behind by a crash between the rename and the registry row. */
async function homeWithOrphan(): Promise<{ home: HomePath; orphan: string }> {
  const home = cleanHome();
  expect((await init(home)).exitCode).toBe(0);
  await expect(createReceptionist(home, PERSONAL, crashAt('after-rename'))).rejects.toThrow('injected crash');
  return { home, orphan: dirOf(home, 'personal') };
}

describe('a crash during creation (B2.11)', () => {
  it('crash before rename leaves nothing', async () => {
    // `init`: the crash leaves the work directory and no registry row.
    const home = cleanHome();
    await expect(initInstance(home, STUDIO, crashAt('before-rename'))).rejects.toThrow(
      'injected crash at before-rename',
    );
    expect(entriesOf(home)).toEqual([expect.stringMatching(/^\.tmp-studio-[0-9a-f]{16}$/)]);
    expect((await registryOf(home)).rows).toEqual([]);
    await expectNothingHalfMade(home, { settled: false });

    // The re-run removes it, audits the removal and creates the receptionist from scratch.
    const again = await init(home);
    expect(again.err).toBe('');
    expect(again.out).toBe(
      [
        `home: ${home}`,
        'receptionist: studio',
        'created: receptionist',
        'existed: home, registry, operator token',
        ...NOTES,
        'Next: cardea receptionist list',
        '',
      ].join('\n'),
    );
    expect(entriesOf(home)).toEqual(['studio']);
    const afterInit = await registryOf(home);
    expect(afterInit.audit).toEqual([
      ['unfinished_receptionist_removed', null],
      ['receptionist_created', afterInit.rows[0]?.id],
    ]);
    await expectNothingHalfMade(home, { settled: true });

    // `receptionist add`: the same, next to a receptionist that stays untouched.
    const studio = snapshot(dirOf(home, 'studio'));
    await expect(createReceptionist(home, PERSONAL, crashAt('before-rename'))).rejects.toThrow('injected crash');
    expect(entriesOf(home)).toEqual([expect.stringMatching(/^\.tmp-personal-[0-9a-f]{16}$/), 'studio']);
    expect((await registryOf(home)).rows.map((row) => row.slug)).toEqual(['studio']);
    await expectNothingHalfMade(home, { settled: false });

    const added = await add(home);
    expect(added.err).toBe('');
    expect(added.out).toBe(`slug: personal\nrecovered: false\n${NOTE_LINES}Next: cardea receptionist list\n`);
    expect(entriesOf(home)).toEqual(['personal', 'studio']);
    expect(snapshot(dirOf(home, 'studio'))).toEqual(studio);
    await expectNothingHalfMade(home, { settled: true });
  });

  it('crash after rename is adopted on re-run', async () => {
    // `init`: the crash leaves a complete directory and no registry row.
    const home = cleanHome();
    await expect(initInstance(home, STUDIO, crashAt('after-rename'))).rejects.toThrow('injected crash at after-rename');
    expect(entriesOf(home)).toEqual(['studio']);
    expect((await registryOf(home)).rows).toEqual([]);
    await expectNothingHalfMade(home, { settled: false });
    const built = await fileOf(home, 'studio');
    expect(built.meta.receptionist_id).toMatch(UUID);

    // The re-run adopts it: the row carries the id the directory was built with, and the output says so.
    const again = await init(home);
    expect(again.err).toBe('');
    expect(again.out).toBe(
      [
        `home: ${home}`,
        'receptionist: studio',
        'created: none',
        'existed: home, registry, operator token',
        'recovered: receptionist',
        ...NOTES,
        'Next: cardea receptionist list',
        '',
      ].join('\n'),
    );
    const afterInit = await registryOf(home);
    expect(afterInit.rows.map((row) => [row.id, row.slug, row.brand, row.blurb, row.state])).toEqual([
      [built.meta.receptionist_id, 'studio', 'Example Studio', 'Design consulting.', 'ready'],
    ]);
    expect(afterInit.audit).toEqual([['receptionist_recovered', built.meta.receptionist_id]]);
    // The rows the build seeded with the settings stay as they were; adoption adds exactly one row.
    expect(built.audit.map((row) => row.kind)).not.toContain('receptionist_recovered');
    expect((await fileOf(home, 'studio')).audit).toEqual([
      ...built.audit,
      { kind: 'receptionist_recovered', actor: 'operator' },
    ]);
    expectPrivate(dirOf(home, 'studio'));
    await expectNothingHalfMade(home, { settled: true });

    // A third run finds everything in place, recovers nothing and changes nothing.
    const before = snapshot(home);
    const third = await init(home);
    expect(third.out).toContain('existed: home, registry, operator token, receptionist\nNext: ');
    expect(third.out).not.toContain('recovered');
    expect(snapshot(home)).toEqual(before);

    // `receptionist add`: adopted the same way, and reported as recovered.
    await expect(createReceptionist(home, PERSONAL, crashAt('after-rename'))).rejects.toThrow('injected crash');
    expect(entriesOf(home)).toEqual(['personal', 'studio']);
    expect((await registryOf(home)).rows.map((row) => row.slug)).toEqual(['studio']);
    await expectNothingHalfMade(home, { settled: false });

    const added = await add(home);
    expect(added.err).toBe('');
    expect(added.out).toBe(`slug: personal\nrecovered: true\n${NOTE_LINES}Next: cardea receptionist list\n`);
    const list = await cardea({ CARDEA_HOME: home }, 'receptionist', 'list', '--json');
    expect(JSON.parse(list.out)).toEqual({
      receptionists: [
        {
          slug: 'studio',
          brand: 'Example Studio',
          name: 'Front desk (studio)',
          named: false,
          state: 'ready',
          job: 'external-receptionist',
          audience: 'outside',
          assistant: { id: 'studio', name: 'Example Studio', picture: false },
          line_ids: [],
        },
        {
          slug: 'personal',
          brand: 'Example Personal',
          name: 'Front desk (personal)',
          named: false,
          state: 'ready',
          job: 'external-receptionist',
          audience: 'outside',
          assistant: { id: 'personal', name: 'Example Personal', picture: false },
          line_ids: [],
        },
      ],
    });
    await expectNothingHalfMade(home, { settled: true });
  });

  it('failed registry insert is rolled back', async () => {
    // `init`: the renamed directory is removed in the same run, and no row was written.
    const home = cleanHome();
    await expect(initInstance(home, STUDIO, crashAt('at-registry-insert'))).rejects.toThrow(
      'injected crash at at-registry-insert',
    );
    expect(entriesOf(home)).toEqual([]);
    const rolledBack = await registryOf(home);
    expect(rolledBack.rows).toEqual([]);
    expect(rolledBack.audit).toEqual([['unfinished_receptionist_removed', null]]);
    await expectNothingHalfMade(home, { settled: true });

    // The re-run creates the receptionist from scratch; nothing is recovered.
    const again = await init(home);
    expect(again.err).toBe('');
    expect(again.out).toContain(`created: receptionist\nexisted: home, registry, operator token\n${NOTE_LINES}Next: `);
    await expectNothingHalfMade(home, { settled: true });

    // `receptionist add`: rolled back next to a receptionist that stays untouched.
    const before = snapshot(dirOf(home, 'studio'));
    await expect(createReceptionist(home, PERSONAL, crashAt('at-registry-insert'))).rejects.toThrow('injected crash');
    expect(entriesOf(home)).toEqual(['studio']);
    expect(snapshot(dirOf(home, 'studio'))).toEqual(before);
    expect((await registryOf(home)).rows.map((row) => row.slug)).toEqual(['studio']);
    await expectNothingHalfMade(home, { settled: true });

    const added = await add(home);
    expect(added.out).toBe(`slug: personal\nrecovered: false\n${NOTE_LINES}Next: cardea receptionist list\n`);
    await expectNothingHalfMade(home, { settled: true });
  });
});

describe('adoption (B2.16)', () => {
  it('foreign-instance directory is refused', async () => {
    // Another install: a real receptionist directory with a valid application_id and meta.
    const other = cleanHome('other');
    expect((await init(other, PERSONAL)).exitCode).toBe(0);
    const foreign = dirOf(other, 'personal');

    // `receptionist add`: the copy has private modes and the right owner; only the instance id differs.
    const home = cleanHome();
    expect((await init(home)).exitCode).toBe(0);
    const planted = dirOf(home, 'personal');
    const db = join(planted, 'cardea.db');
    copyPrivate(foreign, planted);
    expect((await fileOf(home, 'personal')).meta.instance_id).toBe((await registryOf(other)).instanceId);
    expect((await registryOf(other)).instanceId).not.toBe((await registryOf(home)).instanceId);
    let before = snapshot(home);

    const added = await add(home);
    expect(added.exitCode).toBe(1);
    expect(added.out).toBe('');
    expect(added.err).toBe(`error: ${refusal(planted, `${db} belongs to another Cardea instance`)}\n`);
    // Refused means untouched: the directory is not deleted, not changed and not registered.
    expect(snapshot(home)).toEqual(before);
    expect((await registryOf(home)).rows.map((row) => row.slug)).toEqual(['studio']);

    // `init`: the same directory in the way of the first receptionist of a fresh instance.
    const fresh = cleanHome('fresh');
    await expect(initInstance(fresh, PERSONAL, crashAt('at-registry-insert'))).rejects.toThrow('injected crash');
    const inFresh = dirOf(fresh, 'personal');
    copyPrivate(foreign, inFresh);
    before = snapshot(fresh);
    const first = await init(fresh, PERSONAL);
    expect(first.exitCode).toBe(1);
    expect(first.err).toBe(
      `error: ${refusal(inFresh, `${join(inFresh, 'cardea.db')} belongs to another Cardea instance`)}\n`,
    );
    expect(snapshot(fresh)).toEqual(before);
    expect((await registryOf(fresh)).rows).toEqual([]);
    rmSync(planted, { recursive: true });

    // The rest of the matrix starts from a directory this instance did build, and breaks one thing at a time.
    await expect(createReceptionist(home, PERSONAL, crashAt('after-rename'))).rejects.toThrow('injected crash');
    const outside = join(testHomeRoot(), 'outside');
    mkdirSync(outside);
    writeFileSync(join(outside, 'kept.txt'), 'kept');
    const cases: { name: string; why: string; plant: () => void; undo: () => void }[] = [
      {
        name: 'a group-readable database',
        why: `${db} has mode 0640, not 0600`,
        plant: () => chmodSync(db, 0o640),
        undo: () => chmodSync(db, 0o600),
      },
      {
        name: 'a world-listable directory',
        why: `${planted} has mode 0755, not 0700`,
        plant: () => chmodSync(planted, 0o755),
        undo: () => chmodSync(planted, 0o700),
      },
      {
        name: 'a loose sub-directory',
        why: `${join(planted, 'adapters')} has mode 0750, not 0700`,
        plant: () => chmodSync(join(planted, 'adapters'), 0o750),
        undo: () => chmodSync(join(planted, 'adapters'), 0o700),
      },
      {
        name: 'a symlink deep in the tree',
        why: `${join(planted, 'adapters', 'link')} is a symlink`,
        plant: () => symlinkSync(outside, join(planted, 'adapters', 'link')),
        undo: () => rmSync(join(planted, 'adapters', 'link')),
      },
      {
        name: 'a symlinked secrets file',
        why: `${join(planted, SECRETS_FILE)} is a symlink`,
        plant: () => {
          rmSync(join(planted, SECRETS_FILE));
          symlinkSync(join(outside, 'kept.txt'), join(planted, SECRETS_FILE));
        },
        undo: () => {
          rmSync(join(planted, SECRETS_FILE));
          writeEmptyPrivate(join(planted, SECRETS_FILE));
        },
      },
    ];
    if (process.getuid?.() === 0) {
      // Only a privileged test run can make a file someone else's; the injected-stat test covers the rest.
      cases.push({
        name: 'a database owned by another user',
        why: `${db} is owned by uid 65534, not by the current user (uid 0)`,
        plant: () => chownSync(db, 65534, 0),
        undo: () => chownSync(db, 0, 0),
      });
    }
    for (const item of cases) {
      item.plant();
      before = snapshot(home);
      const run = await add(home);
      expect(run.exitCode, item.name).toBe(1);
      expect(run.err, item.name).toBe(`error: ${refusal(planted, item.why)}\n`);
      expect(snapshot(home), item.name).toEqual(before);
      expect(
        (await registryOf(home)).rows.map((row) => row.slug),
        item.name,
      ).toEqual(['studio']);
      item.undo();
    }
    expect(readFileSync(join(outside, 'kept.txt'), 'utf8')).toBe('kept');

    // The slug directory itself as a symlink never reaches the adoption checks: the contained join refuses it.
    const real = join(testHomeRoot(), 'moved-aside');
    cpSync(planted, real, { recursive: true });
    rmSync(planted, { recursive: true });
    symlinkSync(real, planted);
    const linked = await add(home);
    expect(linked.exitCode).toBe(1);
    expect(linked.err).toBe(
      `error: ${planted} is a symlink; replace it with a real directory (Cardea refuses symlinks)\n`,
    );
    expect((await registryOf(home)).rows.map((row) => row.slug)).toEqual(['studio']);
    expect(tree(real)).toEqual(['adapters', 'cardea.db', SECRETS_FILE]);
  });

  it('a directory owned by another user is refused (injected stat)', async () => {
    const { home, orphan } = await homeWithOrphan();
    const dir = containedReceptionistDir(home, PERSONAL.slug, { mustExist: true });
    if (!dir.ok) throw new Error(dir.reason);
    const mine = process.getuid?.() ?? 0;
    const theirs = mine + 1;
    /** `lstat` that reports `path` as someone else's, and everything else as it is. */
    const ownedByAnother =
      (path: string) =>
      (at: string): Stats => {
        const stat = lstatSync(at);
        return at === path ? (Object.assign(Object.create(stat), { uid: theirs }) as Stats) : stat;
      };

    const registry = await openSystemStore(home);
    try {
      for (const path of [orphan, join(orphan, 'cardea.db'), join(orphan, SECRETS_FILE), join(orphan, 'adapters')]) {
        expect(await inspectOrphan(registry, dir.dir, { lstat: ownedByAnother(path) }), path).toEqual({
          ok: false,
          why: `${path} is owned by uid ${theirs}, not by the current user (uid ${mine})`,
        });
      }
      // With the real owner the same directory passes every check, and inspecting it wrote nothing.
      const before = snapshot(home);
      expect(await inspectOrphan(registry, dir.dir)).toEqual({
        ok: true,
        candidate: { id: expect.stringMatching(UUID), brand: 'Example Personal', blurb: 'Personal calendar.' },
      });
      expect(snapshot(home)).toEqual(before);
      expect((await registry.listReceptionists()).map((row) => row.slug)).toEqual(['studio']);
    } finally {
      await registry.close();
    }
  });

  it('a directory whose owner cannot be checked is refused (no process.getuid, PANT-3717)', async () => {
    const { home } = await homeWithOrphan();
    const dir = containedReceptionistDir(home, PERSONAL.slug, { mustExist: true });
    if (!dir.ok) throw new Error(dir.reason);
    const registry = await openSystemStore(home);
    try {
      const before = snapshot(home);
      expect(await withoutGetuid(() => inspectOrphan(registry, dir.dir))).toEqual({
        ok: false,
        why: 'its owner could not be checked (this system does not report the current user id)',
      });
      expect(snapshot(home)).toEqual(before);
      // With the owner check back, the same directory is adoptable as before.
      expect((await inspectOrphan(registry, dir.dir)).ok).toBe(true);
    } finally {
      await registry.close();
    }
  });

  it('on Windows a directory is adopted by its access list and owner, never by mode or uid (PANT-3727)', async () => {
    const { home, orphan } = await homeWithOrphan();
    const dir = containedReceptionistDir(home, PERSONAL.slug, { mustExist: true });
    if (!dir.ok) throw new Error(dir.reason);
    const registry = await openSystemStore(home);
    try {
      const before = snapshot(home);
      // A private tree passes, even where this system reports no uid, as Windows does.
      const access = fakeAccess();
      expect(await withoutGetuid(() => inspectOrphan(registry, dir.dir, { access }))).toEqual({
        ok: true,
        candidate: { id: expect.stringMatching(UUID), brand: 'Example Personal', blurb: 'Personal calendar.' },
      });
      // A loose mode means nothing there; only the access list counts.
      chmodSync(join(orphan, SECRETS_FILE), 0o644);
      expect((await inspectOrphan(registry, dir.dir, { access: fakeAccess() })).ok).toBe(true);
      chmodSync(join(orphan, SECRETS_FILE), 0o600);

      const secrets = join(orphan, SECRETS_FILE);
      const open = `O:${USER_SID}G:${USER_SID}D:P(A;;FA;;;${USER_SID})(A;;FR;;;WD)`;
      expect(await inspectOrphan(registry, dir.dir, { access: fakeAccess({ sddl: { [secrets]: open } }) })).toEqual({
        ok: false,
        why: `${secrets} is not private: Everyone may open it`,
      });
      const theirs = `O:${OTHER_SID}G:${OTHER_SID}D:P(A;;FA;;;${USER_SID})`;
      expect(await inspectOrphan(registry, dir.dir, { access: fakeAccess({ sddl: { [orphan]: theirs } }) })).toEqual({
        ok: false,
        why: `${orphan} is not private: it is owned by ${OTHER_SID}, not by the current user (${USER_SID})`,
      });
      // When Windows cannot report the lists, the directory is refused; it never passes unchecked.
      const blind = fakeAccess({
        readSddl: () => {
          throw new Error('Windows did not report who may open it (no answer)');
        },
      });
      expect(await inspectOrphan(registry, dir.dir, { access: blind })).toEqual({
        ok: false,
        why: 'it cannot be checked (Windows did not report who may open it (no answer))',
      });
      expect(snapshot(home)).toEqual(before);
    } finally {
      await registry.close();
    }
  });

  it('a directory that is not a complete receptionist of this instance is refused', async () => {
    const { home, orphan } = await homeWithOrphan();
    const db = join(orphan, 'cardea.db');
    const expectRefused = async (why: string) => {
      const before = snapshot(home);
      const run = await add(home);
      expect(run.exitCode, why).toBe(1);
      expect(run.err, why).toBe(`error: ${refusal(orphan, why)}\n`);
      expect(snapshot(home), why).toEqual(before);
      expect(
        (await registryOf(home)).rows.map((row) => row.slug),
        why,
      ).toEqual(['studio']);
    };
    const { rows } = await registryOf(home);
    const own = (await fileOf(home, 'personal')).meta.receptionist_id;

    // A copy of a receptionist that is already registered under another slug.
    await sql(db, `update meta set value = '${rows[0]?.id}' where key = 'receptionist_id'`);
    await expectRefused(`${db} is a copy of the receptionist studio`);
    // A receptionist id that is not an opaque id, and none at all.
    await sql(db, "update meta set value = '../studio' where key = 'receptionist_id'");
    await expectRefused(`${db} is not a complete Cardea receptionist database`);
    await sql(db, "delete from meta where key = 'receptionist_id'");
    await expectRefused(`${db} is not a complete Cardea receptionist database`);
    await sql(db, `insert into meta (key, value) values ('receptionist_id', '${own}')`);
    // Another application's database at that path.
    await sql(db, 'pragma application_id = 7');
    await expectRefused(
      `${db} has application_id 7, expected 1129464881; it is not the database Cardea expects here, move it aside`,
    );
    await sql(db, 'pragma application_id = 1129464881');
    // Parts of the layout missing.
    rmSync(join(orphan, SECRETS_FILE));
    await expectRefused('it has no secrets.env');
    writeEmptyPrivate(join(orphan, SECRETS_FILE));
    rmSync(db);
    await expectRefused('it has no cardea.db');

    // An empty directory in the way of `init` on an instance with no receptionist yet.
    const fresh = cleanHome('fresh');
    await expect(initInstance(fresh, STUDIO, crashAt('at-registry-insert'))).rejects.toThrow('injected crash');
    mkdirSync(dirOf(fresh, 'studio'), { mode: 0o700 });
    const first = await init(fresh);
    expect(first.exitCode).toBe(1);
    expect(first.err).toBe(`error: ${refusal(dirOf(fresh, 'studio'), 'it has no cardea.db')}\n`);
    expect(tree(dirOf(fresh, 'studio'))).toEqual([]);
  });

  it('matching directory is adopted', async () => {
    const { home, orphan } = await homeWithOrphan();
    const built = await fileOf(home, 'personal');
    expect(built.meta.instance_id).toBe((await registryOf(home)).instanceId);
    expectPrivate(orphan);
    const files = tree(orphan);

    // Other answers on the re-run change nothing: the row is written from what the directory was built with.
    const added = await add(home, { slug: PERSONAL.slug, brand: 'Another Brand', blurb: 'Other.' });
    expect(added.err).toBe('');
    expect(added.exitCode).toBe(0);
    expect(added.out).toBe(`slug: personal\nrecovered: true\n${NOTE_LINES}Next: cardea receptionist list\n`);

    const { rows, audit } = await registryOf(home);
    expect(rows.map((row) => [row.id, row.slug, row.brand, row.blurb, row.state])).toEqual([
      [expect.stringMatching(UUID), 'studio', 'Example Studio', 'Design consulting.', 'ready'],
      [built.meta.receptionist_id, 'personal', 'Example Personal', 'Personal calendar.', 'ready'],
    ]);
    expect(audit).toEqual([
      ['receptionist_created', rows[0]?.id],
      ['receptionist_recovered', built.meta.receptionist_id],
    ]);
    const adopted = await fileOf(home, 'personal');
    expect(adopted.meta).toEqual(built.meta);
    expect(adopted.profile).toEqual({ brand: 'Example Personal', blurb: 'Personal calendar.' });
    // The rows the build seeded with the settings stay as they were; adoption adds exactly one row.
    expect(built.audit.map((row) => row.kind)).not.toContain('receptionist_recovered');
    expect(adopted.audit).toEqual([...built.audit, { kind: 'receptionist_recovered', actor: 'operator' }]);
    // Nothing was loosened in the directory and nothing was added but the built-in memory's own
    // directory, made when the check after setup first opened it; it now opens as that receptionist.
    expect(files).toEqual(['adapters', 'cardea.db', SECRETS_FILE]);
    expect(tree(orphan)).toEqual(['adapters', join('adapters', 'memory.builtin'), 'cardea.db', SECRETS_FILE]);
    expectPrivate(orphan);
    await expectNothingHalfMade(home, { settled: true });

    // Adopted once: a second add of the slug is the ordinary "already exists" refusal.
    const twice = await add(home);
    expect(twice.exitCode).toBe(1);
    expect(twice.err).toContain('The receptionist personal already exists.');
  });
});

describe('leftover work directories', () => {
  it('a leftover work directory is removed by the next run and the removal is audited', async () => {
    const home = cleanHome();
    expect((await init(home)).exitCode).toBe(0);
    // One left by a crash, one from an older crash of another slug, and one entry that is not Cardea's.
    await expect(createReceptionist(home, PERSONAL, crashAt('before-rename'))).rejects.toThrow('injected crash');
    const older = dirOf(home, '.tmp-reception-0123456789abcdef');
    mkdirSync(join(older, 'adapters'), { recursive: true });
    writeFileSync(join(older, 'cardea.db-wal'), 'half written');
    const notOurs = dirOf(home, '.tmp-notes');
    mkdirSync(notOurs);
    const leftovers = entriesOf(home).filter((name) => WORK_DIR.test(name));
    expect(leftovers).toHaveLength(2);
    const studio = snapshot(dirOf(home, 'studio'));

    // A second `init` of the receptionist that exists is enough: it creates nothing and cleans up.
    const again = await init(home);
    expect(again.err).toBe('');
    expect(again.out).toContain('created: none\nexisted: home, registry, operator token, receptionist\n');
    expect(entriesOf(home)).toEqual(['.tmp-notes', 'studio']);
    expect(snapshot(dirOf(home, 'studio'))).toEqual(studio);
    const { rows, audit } = await registryOf(home);
    expect(audit).toEqual([
      ['receptionist_created', rows[0]?.id],
      ['unfinished_receptionist_removed', null],
      ['unfinished_receptionist_removed', null],
    ]);

    // `receptionist add` cleans up too, before it builds anything.
    mkdirSync(older);
    const added = await add(home);
    expect(added.out).toBe(`slug: personal\nrecovered: false\n${NOTE_LINES}Next: cardea receptionist list\n`);
    expect(entriesOf(home)).toEqual(['.tmp-notes', 'personal', 'studio']);
    expect((await registryOf(home)).audit.map(([kind]) => kind)).toEqual([
      'receptionist_created',
      'unfinished_receptionist_removed',
      'unfinished_receptionist_removed',
      'unfinished_receptionist_removed',
      'receptionist_created',
    ]);
    await expectNothingHalfMade(home, { settled: false });
  });

  it('a symlink where a work directory would be is refused, naming the path and the fix', async () => {
    const home = cleanHome();
    expect((await init(home)).exitCode).toBe(0);
    const outside = join(testHomeRoot(), 'outside');
    mkdirSync(outside);
    writeFileSync(join(outside, 'kept.txt'), 'kept');
    const link = dirOf(home, '.tmp-personal-0123456789abcdef');
    symlinkSync(outside, link);
    const before = snapshot(home);

    for (const run of [await add(home), await init(home)]) {
      expect(run.exitCode).toBe(1);
      expect(run.out).toBe('');
      expect(run.err).toBe(`error: ${link} is a symlink and Cardea will not follow or remove it; remove the link\n`);
    }
    expect(snapshot(home)).toEqual(before);
    expect(readFileSync(join(outside, 'kept.txt'), 'utf8')).toBe('kept');
    expect((await registryOf(home)).audit.map(([kind]) => kind)).toEqual(['receptionist_created']);

    // A work directory holding a link is removed without following the link.
    rmSync(link);
    mkdirSync(link, { mode: 0o700 });
    symlinkSync(outside, join(link, 'adapters'));
    expect((await add(home)).exitCode).toBe(0);
    expect(existsSync(link)).toBe(false);
    expect(readFileSync(join(outside, 'kept.txt'), 'utf8')).toBe('kept');
  });
});
