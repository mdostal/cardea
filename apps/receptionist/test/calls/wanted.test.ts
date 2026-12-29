// PANT-4179 (s36-wanted): "Did you want this call?" Given a finished call, one press of yes, no or spam is kept and
// can be changed or taken back; a mark set by an AI client (MCP) is kept as such; conversations.list filters by it on
// every surface; and nothing on the path of a later call reads it. Fictional names and numbers only.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createOperationContext } from '../../src/operations/context.js';
import { operations } from '../../src/operations/index.js';
import type { OperationVia } from '../../src/operations/types.js';
import type { Slug } from '../../src/store/slug.js';
import { homeAcross, phoneCall } from '../calls-store/across.js';
import { type Fixture, seed } from '../calls-store/fixtures.js';

const CALLER = '+14155550142';

async function desk() {
  const f = await homeAcross({ front: 'Example Studio' });
  await seed(f, 'front', [
    phoneCall({ id: 'c1', minute: 1, contact: 'ct_a', from: CALLER, line: 'ln_a' }),
    phoneCall({ id: 'c2', minute: 2, contact: 'ct_b', from: CALLER, line: 'ln_a' }),
    phoneCall({ id: 'c3', minute: 3, contact: 'ct_c', from: null, line: 'ln_a' }),
  ]);
  return f;
}

const on = (f: Fixture, via: OperationVia) => {
  const ctx = createOperationContext({ home: f.home, via, services: f.services });
  return (name: string, input: unknown) => operations.invoke(ctx, name, input) as Promise<Record<string, unknown>>;
};

const mark = (f: Fixture, via: OperationVia, id: string, value: string) =>
  on(f, via)('calls.wanted', { slug: 'front', id, mark: value }) as Promise<{
    call_id: string;
    wanted: { mark: string; set_by: string; marked_at: string; updated_at: string } | null;
    changed: boolean;
  }>;

const listed = async (f: Fixture, input: Record<string, unknown>) =>
  ((await on(f, 'api')('conversations.list', input)) as { conversations: { id: string }[] }).conversations.map(
    ({ id }) => id,
  );

const shown = async (f: Fixture, id: string) =>
  ((await on(f, 'api')('calls.show', { slug: 'front', id })) as { call: { wanted: unknown } }).call.wanted;

describe('calls.wanted (PANT-4179)', () => {
  it('keeps one press, changes it, and takes it back', async () => {
    const f = await desk();
    expect(await shown(f, 'c1')).toBeNull();

    const yes = await mark(f, 'cli', 'c1', 'yes');
    expect(yes).toMatchObject({ call_id: 'c1', changed: true, wanted: { mark: 'yes', set_by: 'person' } });
    expect(await shown(f, 'c1')).toMatchObject({ mark: 'yes', set_by: 'person' });

    // The same press again changes nothing.
    expect(await mark(f, 'cli', 'c1', 'yes')).toMatchObject({ changed: false, wanted: { mark: 'yes' } });

    // A change keeps when it was first marked.
    const spam = await mark(f, 'api', 'c1', 'spam');
    expect(spam).toMatchObject({ changed: true, wanted: { mark: 'spam', set_by: 'person' } });
    expect(spam.wanted?.marked_at).toBe(yes.wanted?.marked_at);
    expect(await shown(f, 'c1')).toMatchObject({ mark: 'spam' });

    expect(await mark(f, 'api', 'c1', 'none')).toEqual({ call_id: 'c1', wanted: null, changed: true });
    expect(await shown(f, 'c1')).toBeNull();
    expect(await mark(f, 'api', 'c1', 'none')).toEqual({ call_id: 'c1', wanted: null, changed: false });
  });

  it('keeps a mark set by an AI client as such, and a person pressing it again makes it theirs', async () => {
    const f = await desk();
    expect(await mark(f, 'mcp', 'c2', 'no')).toMatchObject({ wanted: { mark: 'no', set_by: 'ai_client' } });
    expect(await shown(f, 'c2')).toMatchObject({ mark: 'no', set_by: 'ai_client' });
    expect(await mark(f, 'cli', 'c2', 'no')).toMatchObject({ changed: true, wanted: { set_by: 'person' } });
  });

  it('refuses a call that is not there and a mark it does not know', async () => {
    const f = await desk();
    await expect(mark(f, 'cli', 'c9', 'yes')).rejects.toThrow(/no such call for receptionist front/);
    await expect(mark(f, 'cli', 'c1', 'maybe')).rejects.toThrow();
  });

  it('needs the write scope and is on the CLI, API and MCP', () => {
    const op = operations.get('calls.wanted');
    expect(op?.scopes).toEqual(['write']);
    expect(op?.mutates).toBe(true);
    expect(op?.surfaces).toEqual({ cli: true, api: true, mcp: true });
  });

  it('filters conversations.list by the mark and by who set it', async () => {
    const f = await desk();
    await mark(f, 'cli', 'c1', 'yes');
    await mark(f, 'mcp', 'c2', 'spam');

    expect(await listed(f, { wanted: 'yes' })).toEqual(['c1']);
    expect(await listed(f, { wanted: 'spam' })).toEqual(['c2']);
    expect(await listed(f, { wanted: 'no' })).toEqual([]);
    expect(await listed(f, { wanted: 'unmarked' })).toEqual(['c3']);
    expect(await listed(f, { wanted_by: 'person' })).toEqual(['c1']);
    expect(await listed(f, { wanted_by: 'ai_client' })).toEqual(['c2']);
    expect(await listed(f, { wanted: 'spam', wanted_by: 'person' })).toEqual([]);
    expect(await listed(f, { wanted: 'unmarked', wanted_by: 'person' })).toEqual([]);
    expect(await listed(f, {})).toEqual(['c3', 'c2', 'c1']);
  });

  it('goes with its call when the call is deleted', async () => {
    const f = await desk();
    await mark(f, 'cli', 'c1', 'yes');
    const store = await f.stores.get(f.slugs.front as Slug);
    // Every other row that names the call goes first, as erasing a person does; the mark is left to the cascade.
    const tables = await store.all<{ name: string }>(
      `select m.name from sqlite_master m, pragma_foreign_key_list(m.name) k
        where m.type = 'table' and k."table" = 'calls' and m.name <> 'call_wanted'`,
    );
    await store.transaction(async (tx) => {
      for (const { name } of tables) await tx.run(`delete from ${name} where call_id = ?`, ['c1']);
      await tx.run('delete from calls where id = ?', ['c1']);
    });
    expect(await store.get('select call_id from call_wanted where call_id = ?', ['c1'])).toBeUndefined();
  });
});

describe('no mark changes how a later call is handled (PANT-4179)', () => {
  // Only these read or write the mark; nothing on the path of a call (host, rules, screening, memory, routing) does.
  const ALLOWED = new Set([
    'src/calls/wanted.ts',
    'src/calls/records.ts',
    'src/calls/sqlite-store.ts',
    'src/calls/conversations.ts',
    'src/operations/ops/calls-wanted.ts',
    'src/operations/ops/calls.ts',
    'src/operations/ops/conversations.ts',
    'src/operations/index.ts',
    'src/cli/commands/calls.ts',
    'src/control/ui/browser-operations.ts',
  ]);
  const root = join(import.meta.dirname, '../..');
  const files = (dir: string): string[] =>
    readdirSync(dir).flatMap((name) => {
      const path = join(dir, name);
      return statSync(path).isDirectory() ? files(path) : path.endsWith('.ts') ? [path] : [];
    });

  it('is read only by its operation, calls.show and the conversation filters', () => {
    const readers = files(join(root, 'src'))
      .filter((path) =>
        /call_wanted|calls\/wanted|calls-wanted|calls\.wanted|getWanted|setWanted/.test(readFileSync(path, 'utf8')),
      )
      .map((path) => relative(root, path));
    expect(readers.filter((path) => !ALLOWED.has(path))).toEqual([]);
  });
});
