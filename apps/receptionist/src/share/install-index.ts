// The install's private index (s23-private-index, docs/plan.md section 3.3 of cardea-s23-improve-for-others): at share
// time, everything the install keeps, read into memory for layer 3 of the lesson checker (private-index.ts). It reads
// every table of every database the install keeps (`instance.db`, `install/memory.db`, each registered receptionist's
// `cardea.db`) and the text files of every character folder, so a table added later is indexed without a change here.
// Every file is opened read-only and nothing is written: the index lives in memory and is never written out.
//
// Fail-closed: a missing registry, a registered receptionist whose file is missing or unreadable, or any read error
// gives `{ ok: false }`, and the checker then refuses every lesson. The reason is a code, never a path or a value.
import { type Dirent, existsSync, readdirSync, readFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import { libraryRoot } from '../character/library.js';
import { INSTALL_DIR, INSTALL_MEMORY_APPLICATION_ID, INSTALL_MEMORY_DB } from '../store/install-memory-store.js';
import { RECEPTIONIST_APPLICATION_ID, RECEPTIONIST_DB } from '../store/receptionist-store.js';
import { containedReceptionistDir, type HomePath, parseSlug } from '../store/slug.js';
import { openStoreForReading, type Store } from '../store/sqlite.js';
import { INSTANCE_DB, REGISTRY_APPLICATION_ID } from '../store/system-store.js';
import { PrivateIndexBuilder, type PrivateIndexResult } from './private-index.js';
import { SHARE_TABLES } from './store.js';

/** The settings paths that hold the operator's own wording: every word of them is indexed, however long. */
const OWN_SETTINGS = [
  'persona',
  'response_rules.never_say',
  'response_rules.screening.persona',
  'meetings.cover.operator_names',
  'meetings.opening_line',
  'improve.style_notes',
];
const OWN_COLUMNS = new Set(['brand', 'blurb', 'memory_note', 'operator_name']);
const CHARACTER_FILES = new Set(['.yaml', '.yml', '.json', '.md', '.txt']);

/** Whether a value is a person's or a business's own text rather than a stored value of any kind. */
function isOwnText(table: string, column: string, row: Record<string, unknown>, path: string): boolean {
  if (OWN_COLUMNS.has(column)) return true;
  if (table === 'settings' && column === 'document')
    return OWN_SETTINGS.some((own) => path === own || path.startsWith(`${own}.`));
  return table === 'adapter_kv' && typeof row.key === 'string' && row.key.startsWith('memory.');
}

/** Each text leaf of a stored text: the text itself, or the leaves of the JSON it holds. */
function eachLeaf(text: string, visit: (leaf: string, path: string) => void): void {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    visit(text, '');
    return;
  }
  const walk = (value: unknown, path: string): void => {
    if (typeof value === 'string') visit(value, path);
    else if (Array.isArray(value)) for (const item of value) walk(item, path);
    else if (value !== null && typeof value === 'object')
      for (const [key, item] of Object.entries(value)) {
        visit(key, path);
        walk(item, path === '' ? key : `${path}.${key}`);
      }
  };
  walk(parsed, '');
}

/**
 * Adds every text value of every regular table of `store`. Virtual tables are read through their shadow tables. The
 * share tables are left out: they hold only checked lesson text, and a share's own text must not refuse it when it is
 * checked again after an edit (s23-setting-and-approval).
 */
async function addDatabase(store: Store, builder: PrivateIndexBuilder): Promise<void> {
  const tables = await store.all<{ name: string; sql: string | null }>(
    "select name, sql from sqlite_schema where type = 'table'",
  );
  for (const { name, sql } of tables) {
    if (/^\s*create\s+virtual\b/i.test(sql ?? '') || SHARE_TABLES.includes(name)) continue;
    const rows = await store.all<Record<string, unknown>>(`select * from "${name.replaceAll('"', '""')}"`);
    for (const row of rows) {
      for (const [column, value] of Object.entries(row)) {
        if (typeof value !== 'string' || value === '') continue;
        // A role template's id (PANT-3519): one of Cardea's own four words, nobody's text.
        if (name === 'receptionists' && column === 'job') continue;
        eachLeaf(value, (leaf, path) => {
          if (isOwnText(name, column, row, path)) builder.addOwnText(leaf);
          else builder.addValue(leaf);
        });
      }
    }
  }
}

async function addFile(path: string, applicationId: number, builder: PrivateIndexBuilder): Promise<void> {
  const store = await openStoreForReading(path, { applicationId });
  try {
    await addDatabase(store, builder);
  } finally {
    await store.close();
  }
}

/** Every word of the text files of a character folder, read recursively; symlinks are not followed. */
function addCharacterDir(dir: string, builder: PrivateIndexBuilder): void {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir, { withFileTypes: true }) as Dirent[]) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) addCharacterDir(path, builder);
    else if (entry.isFile() && CHARACTER_FILES.has(extname(entry.name).toLowerCase()))
      builder.addOwnText(readFileSync(path, 'utf8'));
  }
}

/** The index of everything the install at `home` keeps, or `{ ok: false }`. Never throws; writes nothing. */
export async function buildInstallIndex(home: HomePath): Promise<PrivateIndexResult> {
  try {
    const registryPath = join(home, INSTANCE_DB);
    if (!existsSync(registryPath)) return { ok: false, reason: 'no_registry' };
    const builder = new PrivateIndexBuilder();
    const registry = await openStoreForReading(registryPath, { applicationId: REGISTRY_APPLICATION_ID });
    let slugs: string[];
    try {
      slugs = (await registry.all<{ slug: string }>('select slug from receptionists')).map((r) => r.slug);
      await addDatabase(registry, builder);
    } finally {
      await registry.close();
    }
    for (const value of slugs) {
      const slug = parseSlug(value);
      if (!slug.ok) return { ok: false, reason: 'bad_slug' };
      const dir = containedReceptionistDir(home, slug.slug, { mustExist: true });
      if (!dir.ok) return { ok: false, reason: 'no_receptionist_dir' };
      const path = join(dir.dir, RECEPTIONIST_DB);
      if (!existsSync(path)) return { ok: false, reason: 'no_receptionist_db' };
      await addFile(path, RECEPTIONIST_APPLICATION_ID, builder);
      addCharacterDir(join(dir.dir, 'character'), builder);
    }
    // Created on first use: an install that never kept install-wide memory has none to index.
    const memory = join(home, INSTALL_DIR, INSTALL_MEMORY_DB);
    if (existsSync(memory)) await addFile(memory, INSTALL_MEMORY_APPLICATION_ID, builder);
    addCharacterDir(libraryRoot(home), builder);
    return { ok: true, index: builder.build() };
  } catch {
    return { ok: false, reason: 'store_error' };
  }
}
