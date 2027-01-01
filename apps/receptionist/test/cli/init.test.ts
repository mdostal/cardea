// `cardea init`, `receptionist add` and `receptionist list` end to end on the real operations and
// core services (B2.9, B2.10). Every test uses a fresh home under TMPDIR, never the default data directory.

import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createReceptionist, type FaultPoints, initInstance } from '../../src/core/init.js';
import type { HomePath } from '../../src/home/resolve.js';
import { writeAudit } from '../../src/log/audit.js';
import { ReceptionistStores } from '../../src/store/receptionist-store.js';
import { parseSlug, type Slug } from '../../src/store/slug.js';
import { openSystemStore } from '../../src/store/system-store.js';
import { SECRETS_FILE } from '../support/secrets-file.js';
import { testHomeRoot } from '../support/test-home.js';
import { cardea } from './helpers.js';

// A scripted run answers the recording question outright (B6.19); every other answer is a default.
const STUDIO = [
  '--receptionist',
  'studio',
  '--brand',
  'Example Studio',
  '--blurb',
  'Design consulting.',
  '--record-audio',
];

// What setup reports of a new receptionist in this build: the capabilities with no adapter yet,
// and nothing wrong.
const NOTES = ['unavailable: email', 'problems: none'];

const cleanup: (() => Promise<void> | void)[] = [];
let savedUmask: number;

beforeEach(() => {
  // The loose default of a shell: private modes must come from the create calls, not from the umask.
  savedUmask = process.umask(0o022);
});

afterEach(async () => {
  for (const task of cleanup.splice(0).reverse()) await task();
  process.umask(savedUmask);
});

/** A home that does not exist yet, inside the per-test scratch directory. */
function cleanHome(): HomePath {
  return join(testHomeRoot(), 'instance') as HomePath;
}

function slug(input: string): Slug {
  const parsed = parseSlug(input);
  if (!parsed.ok) throw new Error(parsed.reason);
  return parsed.slug;
}

const init = (home: string, args: string[] = STUDIO) => cardea({ CARDEA_HOME: home }, 'init', '--yes', ...args);

/** Every entry under `root`, as a path relative to it. */
function tree(root: string, rel = ''): string[] {
  return readdirSync(join(root, rel))
    .sort()
    .flatMap((name) => {
      const path = join(rel, name);
      return lstatSync(join(root, path)).isDirectory() ? [path, ...tree(root, path)] : [path];
    });
}

const modeOf = (path: string): number => statSync(path).mode & 0o777;

/** Path, kind, mode and content hash of everything in the home. */
function snapshot(home: string): Record<string, string> {
  const entries: Record<string, string> = { '.': `dir ${modeOf(home).toString(8)}` };
  for (const rel of tree(home)) {
    const path = join(home, rel);
    const stat = lstatSync(path);
    const mode = (stat.mode & 0o777).toString(8);
    entries[rel] = stat.isDirectory()
      ? `dir ${mode}`
      : `file ${mode} ${createHash('sha256').update(readFileSync(path)).digest('hex')}`;
  }
  return entries;
}

function operatorToken(home: string): string {
  const line = readFileSync(join(home, SECRETS_FILE), 'utf8')
    .split('\n')
    .find((entry) => entry.startsWith('CARDEA_OPERATOR_TOKEN='));
  return line?.slice('CARDEA_OPERATOR_TOKEN='.length) ?? '';
}

async function openStores(home: HomePath) {
  const registry = await openSystemStore(home);
  cleanup.push(() => registry.close());
  const stores = new ReceptionistStores(home, registry);
  cleanup.push(() => stores.closeAll());
  return { registry, stores };
}

describe('cardea init', () => {
  it('creates the instance and never prints the token', async () => {
    const home = cleanHome();
    const run = await init(home);

    expect(run.err).toBe('');
    expect(run.exitCode).toBe(0);
    // What was created, the resolved home and one next command.
    expect(run.out).toBe(
      [
        `home: ${home}`,
        'receptionist: studio',
        'created: home, registry, operator token, receptionist',
        'existed: none',
        ...NOTES,
        'Next: cardea receptionist list',
        '',
      ].join('\n'),
    );

    // The layout: nothing else is left behind (no work directory, no journal files). The check after
    // setup opened the built-in memory, which made that adapter's own directory.
    expect(tree(home)).toEqual([
      'install',
      'install/memory.db',
      'instance.db',
      'receptionists',
      join('receptionists', 'studio'),
      join('receptionists', 'studio', 'adapters'),
      join('receptionists', 'studio', 'adapters', 'memory.builtin'),
      join('receptionists', 'studio', 'cardea.db'),
      join('receptionists', 'studio', SECRETS_FILE),
      SECRETS_FILE,
    ]);

    // The home and every directory 0700, every file 0600, under umask 022.
    expect(modeOf(home)).toBe(0o700);
    for (const rel of tree(home)) {
      const path = join(home, rel);
      expect(modeOf(path), rel).toBe(lstatSync(path).isDirectory() ? 0o700 : 0o600);
    }

    // A 256-bit token in the install secrets.env, in no output.
    const token = operatorToken(home);
    expect(Buffer.from(token, 'base64url')).toHaveLength(32);
    expect(Buffer.from(token, 'base64url').toString('base64url')).toBe(token);
    expect(readFileSync(join(home, 'receptionists', 'studio', SECRETS_FILE), 'utf8')).toBe('');

    const json = await cardea({ CARDEA_HOME: home }, 'init', '--yes', '--json', ...STUDIO);
    const list = await cardea({ CARDEA_HOME: home }, 'receptionist', 'list', '--json');
    for (const text of [run.out, run.err, json.out, json.err, list.out, list.err]) {
      expect(text).not.toContain(token);
      expect(text).not.toContain('CARDEA_OPERATOR_TOKEN');
    }
    expect(Object.keys(JSON.parse(json.out)).sort()).toEqual(['created', 'existed', 'home', 'next', 'receptionist']);

    // B2.14: the journal files of both databases are private while the databases are open and written.
    const { registry, stores } = await openStores(home);
    const row = await registry.getReceptionist(slug('studio'));
    if (row === undefined) throw new Error('studio is not registered');
    await registry.setReceptionistState(row.id, 'blocked', 'migration_failed');
    await registry.setReceptionistState(row.id, 'ready', null);
    const studio = await stores.get(row.slug);
    await writeAudit(studio, { kind: 'receptionist_ready', actor: 'system', receptionistId: studio.receptionistId });
    for (const db of [join(home, 'instance.db'), join(home, 'receptionists', 'studio', 'cardea.db')]) {
      for (const suffix of ['', '-wal', '-shm']) expect(modeOf(`${db}${suffix}`), `${db}${suffix}`).toBe(0o600);
    }
  });

  it('second init changes nothing', async () => {
    const home = cleanHome();
    expect((await init(home)).exitCode).toBe(0);
    const before = snapshot(home);

    const again = await init(home);
    expect(again.err).toBe('');
    expect(again.exitCode).toBe(0);
    expect(again.out).toBe(
      [
        `home: ${home}`,
        'receptionist: studio',
        'created: none',
        'existed: home, registry, operator token, receptionist',
        'Next: cardea receptionist list',
        '',
      ].join('\n'),
    );
    expect(snapshot(home)).toEqual(before);

    // Other answers for the same slug overwrite nothing either.
    const other = await init(home, ['--receptionist', 'studio', '--brand', 'Another Brand', '--blurb', 'Other.']);
    expect(other.out).toContain('existed: home, registry, operator token, receptionist');
    expect(snapshot(home)).toEqual(before);
    const list = await cardea({ CARDEA_HOME: home }, 'receptionist', 'list', '--json');
    expect(JSON.parse(list.out)).toEqual({
      receptionists: [
        {
          slug: 'studio',
          brand: 'Example Studio',
          name: 'Front desk',
          named: false,
          state: 'ready',
          job: 'external-receptionist',
          audience: 'outside',
          assistant: { id: 'studio', name: 'Example Studio', picture: false },
          line_ids: [],
        },
      ],
    });
  });

  it('creates what is missing in a directory that already exists and keeps an existing token', async () => {
    // `mktemp -d` in the README makes the directory first.
    const home = testHomeRoot() as HomePath;
    const first = await init(home);
    expect(first.out).toContain('created: registry, operator token, receptionist\nexisted: home\n');
    const token = operatorToken(home);

    // The core function reports the same on a re-run, and the token stays as it is.
    const result = await initInstance(home, { slug: slug('studio'), brand: 'Example Studio', blurb: '' });
    expect(result).toEqual({
      ok: true,
      home,
      slug: 'studio',
      created: [],
      existed: ['home', 'registry', 'operator token', 'receptionist'],
    });
    expect(operatorToken(home)).toBe(token);
  });

  it('refuses a home inside a git work tree and names the fix', async () => {
    const inside = fileURLToPath(new URL('../../../../inside-checkout', import.meta.url));
    const run = await cardea(
      { CARDEA_HOME: inside },
      'init',
      '--yes',
      '--receptionist',
      'x',
      '--brand',
      'B',
      '--blurb',
      'b',
    );
    expect(run.exitCode).toBe(1);
    expect(run.out).toBe('');
    expect(run.err).toMatch(/^error: Refusing the Cardea home .*inside-checkout: .* is inside the git work tree /);
    expect(run.err).toContain('Choose a home outside any git repository with --home or CARDEA_HOME.');
    expect(existsSync(inside)).toBe(false);

    const flag = await cardea({}, 'receptionist', 'list', '--home', inside);
    expect(flag.exitCode).toBe(1);
    expect(flag.err).toContain('inside the git work tree');
    expect(existsSync(inside)).toBe(false);
  });

  it('refuses a second first receptionist and names the fix', async () => {
    const home = cleanHome();
    await init(home);
    const before = snapshot(home);
    const run = await init(home, ['--receptionist', 'personal', '--brand', 'Example Studio', '--blurb', 'b']);
    expect(run.exitCode).toBe(1);
    expect(run.out).toBe('');
    expect(run.err).toBe(
      'error: This instance already has a receptionist (studio). ' +
        'Add another with `cardea receptionist add personal`.\n',
    );
    expect(snapshot(home)).toEqual(before);
  });
});

describe('cardea receptionist add and list', () => {
  it('two receptionists share a brand and each lists and reads only its own records', async () => {
    const home = cleanHome();
    await init(home);
    const add = await cardea(
      { CARDEA_HOME: home },
      'receptionist',
      'add',
      'personal',
      '--yes',
      '--brand',
      'Example Studio',
      '--blurb',
      'Personal calendar.',
      '--no-record-audio',
    );
    expect(add.err).toBe('');
    expect(add.out).toBe(
      ['slug: personal', 'recovered: false', ...NOTES, 'Next: cardea receptionist list', ''].join('\n'),
    );

    const list = await cardea({ CARDEA_HOME: home }, 'receptionist', 'list');
    expect(list.err).toBe('');
    expect(list.out).toBe(
      [
        'slug      brand           name                   named  state',
        'studio    Example Studio  Front desk (studio)    false  ready',
        'personal  Example Studio  Front desk (personal)  false  ready',
        '',
      ].join('\n'),
    );

    const { registry, stores } = await openStores(home);
    const rows = await registry.listReceptionists();
    expect(rows.map((row) => [row.slug, row.brand, row.blurb])).toEqual([
      ['studio', 'Example Studio', 'Design consulting.'],
      ['personal', 'Example Studio', 'Personal calendar.'],
    ]);
    const [studioRow, personalRow] = rows;
    if (studioRow === undefined || personalRow === undefined) throw new Error('two receptionists expected');
    expect(studioRow.id).not.toBe(personalRow.id);

    const studio = await stores.get(studioRow.slug);
    const personal = await stores.get(personalRow.slug);
    // Each file holds its own profile and its own audit rows, and nothing of the other.
    expect(await studio.all('select brand, blurb from profile')).toEqual([
      { brand: 'Example Studio', blurb: 'Design consulting.' },
    ]);
    expect(await personal.all('select brand, blurb from profile')).toEqual([
      { brand: 'Example Studio', blurb: 'Personal calendar.' },
    ]);
    expect(await studio.all('select distinct receptionist_id from audit_log')).toEqual([
      { receptionist_id: studioRow.id },
    ]);
    expect(await personal.all('select distinct receptionist_id from audit_log')).toEqual([
      { receptionist_id: personalRow.id },
    ]);
    expect(await studio.all('select * from audit_log where receptionist_id = ?', [personalRow.id])).toEqual([]);
    expect(await personal.all('select * from audit_log where receptionist_id = ?', [studioRow.id])).toEqual([]);
    expect(modeOf(join(home, 'receptionists', 'personal'))).toBe(0o700);
    expect(modeOf(join(home, 'receptionists', 'personal', 'cardea.db'))).toBe(0o600);
  });

  it('each creation writes an audit_log row and a system_audit row', async () => {
    const home = cleanHome();
    await init(home);
    await cardea(
      { CARDEA_HOME: home },
      'receptionist',
      'add',
      'personal',
      '--yes',
      '--brand',
      'B',
      '--blurb',
      'b',
      '--record-audio',
    );

    const { registry, stores } = await openStores(home);
    const rows = await registry.listReceptionists();
    expect(rows).toHaveLength(2);
    const system = await registry.listSystemAudit();
    expect(system.map((entry) => [entry.kind, entry.receptionistId])).toEqual(
      rows.map((row) => ['receptionist_created', row.id]),
    );
    for (const row of rows) {
      const store = await stores.get(row.slug);
      // The values seeded from the type preset (B5.16) come first, written by the system; then the
      // answers setup gave that differ from the preset, by the operator: the recording choice and its words, the
      // 30 days its sound is kept (PANT-3736), the role's knowledge levels and the screening rules.
      const seeded = (kind: string) => ({ kind, actor: 'system', receptionist_id: row.id });
      expect(await store.all('select kind, actor, receptionist_id from audit_log order by rowid')).toEqual([
        ...Array.from({ length: 5 }, () => seeded('settings_changed')),
        seeded('adapter_changed'),
        { kind: 'settings_changed', actor: 'operator', receptionist_id: row.id },
        { kind: 'settings_changed', actor: 'operator', receptionist_id: row.id },
        { kind: 'settings_changed', actor: 'operator', receptionist_id: row.id },
        { kind: 'settings_changed', actor: 'operator', receptionist_id: row.id },
        { kind: 'settings_changed', actor: 'operator', receptionist_id: row.id },
        { kind: 'receptionist_created', actor: 'operator', receptionist_id: row.id },
      ]);
      expect(
        await store.all(
          "select setting_key, from_value, to_value, surface from audit_log where actor = 'operator' and kind = 'settings_changed'",
        ),
      ).toEqual([
        { setting_key: 'recording.wording', from_value: null, to_value: 'short', surface: 'cli' },
        { setting_key: 'recording.audio_default', from_value: 'not_chosen', to_value: 'true', surface: 'cli' },
        { setting_key: 'retention.recordings_days', from_value: null, to_value: '30', surface: 'cli' },
        // The role's knowledge levels (PANT-3336), by their key alone like a rule block.
        { setting_key: 'knowledge.levels', from_value: null, to_value: null, surface: 'cli' },
        // A rule block is audited by its key alone; none of it is in the row.
        { setting_key: 'response_rules.screening', from_value: null, to_value: null, surface: 'cli' },
      ]);
    }
  });

  it('every error names the fix and changes nothing', async () => {
    // A home that was never initialised: nothing is created by add or list.
    const empty = testHomeRoot();
    const noInitAdd = await cardea({ CARDEA_HOME: empty }, 'receptionist', 'add', 'studio', '--blurb', 'b');
    expect(noInitAdd.exitCode).toBe(1);
    expect(noInitAdd.err).toMatch(/^error: --brand: /);
    const addFirst = await cardea(
      { CARDEA_HOME: empty },
      'receptionist',
      'add',
      'studio',
      '--yes',
      '--brand',
      'B',
      '--blurb',
      'b',
    );
    const listFirst = await cardea({ CARDEA_HOME: empty }, 'receptionist', 'list');
    for (const run of [addFirst, listFirst]) {
      expect(run.exitCode).toBe(1);
      expect(run.out).toBe('');
      expect(run.err).toBe(`error: ${empty} is not a Cardea instance home yet. ` + 'Run `cardea init` first.\n');
    }
    expect(tree(empty)).toEqual([]);

    const home = cleanHome();
    await init(home);
    const before = snapshot(home);

    const twice = await cardea({ CARDEA_HOME: home }, 'receptionist', 'add', 'studio', '--brand', 'B', '--blurb', 'b');
    expect(twice.exitCode).toBe(1);
    expect(twice.err).toBe(
      'error: The receptionist studio already exists. Choose another slug; `cardea receptionist list` shows the ones in use.\n',
    );

    const bad = await cardea({ CARDEA_HOME: home }, 'receptionist', 'add', '.tmp-x', '--brand', 'B', '--blurb', 'b');
    expect(bad.exitCode).toBe(1);
    // The short name is optional at the command line (PANT-2741): the wizard suggests one when it is left out.
    expect(bad.err).toMatch(/^error: \[slug\]: slug "\.tmp-x" is a reserved name; choose another name/);

    expect(snapshot(home)).toEqual(before);
  });

  it('refuses a directory that is in the way and names it', async () => {
    const home = cleanHome();
    await init(home);
    const orphan = join(home, 'receptionists', 'personal');
    mkdirSync(orphan, { mode: 0o700 });
    const before = snapshot(home);

    const result = await createReceptionist(home, { slug: slug('personal'), brand: 'B', blurb: 'b' });
    expect(result).toEqual({
      ok: false,
      reason: `${orphan} already exists but is not in the registry, and Cardea will not adopt it: it has no cardea.db. Move it aside or choose another slug.`,
    });
    expect(snapshot(home)).toEqual(before);
  });
});

describe('create order', () => {
  it('builds in a work directory, renames it, then writes the registry row last', async () => {
    const home = cleanHome();
    await init(home);
    const root = join(home, 'receptionists');
    const seen: { point: string; entries: string[]; built: boolean; registered: boolean }[] = [];
    const faults: FaultPoints = {
      async hit(point) {
        const entries = readdirSync(root).sort();
        const work = entries.find((name) => name.startsWith('.tmp-personal-'));
        const observer = await openSystemStore(home);
        try {
          seen.push({
            point,
            entries: entries.map((name) => (name === work ? '.tmp-personal-*' : name)),
            built: existsSync(join(root, work ?? 'personal', 'cardea.db')),
            registered: (await observer.getReceptionist(slug('personal'))) !== undefined,
          });
        } finally {
          await observer.close();
        }
        if (work !== undefined) {
          expect(work).toMatch(/^\.tmp-personal-[0-9a-f]{16}$/);
          expect(modeOf(join(root, work))).toBe(0o700);
          expect(modeOf(join(root, work, 'cardea.db'))).toBe(0o600);
        }
      },
    };

    const result = await createReceptionist(home, { slug: slug('personal'), brand: 'B', blurb: 'b' }, faults);
    expect(result).toEqual({ ok: true, slug: 'personal', recovered: false });
    expect(seen).toEqual([
      { point: 'before-rename', entries: ['.tmp-personal-*', 'studio'], built: true, registered: false },
      { point: 'after-rename', entries: ['personal', 'studio'], built: true, registered: false },
      { point: 'at-registry-insert', entries: ['personal', 'studio'], built: true, registered: false },
    ]);
    expect(readdirSync(root).sort()).toEqual(['personal', 'studio']);
    const list = await cardea({ CARDEA_HOME: home }, 'receptionist', 'list', '--json');
    expect(JSON.parse(list.out).receptionists.map((r: { slug: string }) => r.slug)).toEqual(['studio', 'personal']);
  });
});
