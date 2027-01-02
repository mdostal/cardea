// M5.73: the export holds every node, key and edge once, in a private file that is never written over
// and never inside a git work tree.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { onCleanup } from '../store/fixtures.js';
import { call, interactions, NAME, OTHER_PHONE, PHONE, person, type Rig, rig } from './support.js';

function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), 'cardea-export-'));
  onCleanup(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const lines = (file: string) =>
  readFileSync(file, 'utf8')
    .trimEnd()
    .split('\n')
    .map((line) => JSON.parse(line) as { type: string; [key: string]: unknown });

/** 30 nodes, 12 keys and 20 edges. */
async function fill(r: Rig): Promise<void> {
  for (let i = 0; i < 12; i++) {
    const phone = `+131255501${String(i).padStart(2, '0')}`;
    await person(r, { id: `person-${i}`, name: `Person ${i}`, phone });
  }
  for (let i = 0; i < 18; i++) await r.graph.upsertNode({ id: `note-${i}`, kind: 'note', title: `Note ${i}` });
  for (let i = 0; i < 20; i++) {
    await r.graph.link({
      from: `note-${i % 18}`,
      to: `person-${i % 12}`,
      rel: i < 18 ? 'about' : 'related_to',
      visibility: 'private',
      provenance: 'operator',
    });
  }
}

describe('memory.export (M5.73)', () => {
  it('export is complete and private', async () => {
    const r = await rig();
    await fill(r);
    const file = join(scratch(), 'knowledge.jsonl');
    const { out, err, code } = await r.cli(['memory', 'export', 'studio', '--to', file, '--json']);
    expect(err).toBe('');
    expect(code).toBe(0);
    expect(JSON.parse(out)).toMatchObject({ nodes: 30, addresses: 12, edges: 20, remembered: 0 });

    const written = lines(file);
    expect(written).toHaveLength(63);
    expect(written.at(-1)).toEqual({ type: 'trailer', counts: { nodes: 30, keys: 12, edges: 20, remembered: 0 } });
    expect(written.filter((line) => line.type === 'node')).toHaveLength(30);
    expect(written.filter((line) => line.type === 'key')).toHaveLength(12);
    expect(written.filter((line) => line.type === 'edge')).toHaveLength(20);
    expect(statSync(file).mode & 0o777).toBe(0o600);

    const before = readFileSync(file);
    const again = await r.cli(['memory', 'export', 'studio', '--to', file]);
    expect(again.code).toBe(1);
    expect(again.err).toContain('already exists');
    expect(readFileSync(file).equals(before)).toBe(true);

    const repo = scratch();
    mkdirSync(join(repo, '.git'));
    mkdirSync(join(repo, 'deep'));
    const inside = join(repo, 'deep', 'knowledge.jsonl');
    const refused = await r.cli(['memory', 'export', 'studio', '--to', inside]);
    expect(refused.code).toBe(1);
    expect(refused.err).toContain('inside a git work tree');
    expect(existsSync(inside)).toBe(false);

    // A link to somewhere else does not get round either rule.
    const outside = scratch();
    symlinkSync(join(repo, 'deep'), join(outside, 'link'));
    const linked = await r.cli(['memory', 'export', 'studio', '--to', join(outside, 'link', 'knowledge.jsonl')]);
    expect(linked.err).toContain('inside a git work tree');
    symlinkSync(join(outside, 'nowhere'), join(outside, 'dangling'));
    const dangling = await r.cli(['memory', 'export', 'studio', '--to', join(outside, 'dangling')]);
    expect(dangling.err).toContain('already exists');
    expect(readdirSync(outside).sort()).toEqual(['dangling', 'link']);
  });

  it('one person: their node, keys, edges, interactions and remembered calls, nobody else', async () => {
    const r = await rig();
    await person(r, { id: 'person-a', phone: PHONE, email: 'jordan@example.com' });
    await interactions(r, 'person-a', PHONE, 3);
    await call(r, 1, PHONE, { text: 'Please ring back.' });
    await person(r, { id: 'person-b', name: 'Robin Example', phone: OTHER_PHONE });
    await call(r, 2, OTHER_PHONE);
    const file = join(scratch(), 'one.jsonl');
    const { err, out } = await r.cli([
      'memory',
      'export',
      'studio',
      '--contact',
      r.contactId(PHONE),
      '--to',
      file,
      '--json',
    ]);
    expect(err).toBe('');
    expect(JSON.parse(out)).toMatchObject({ nodes: 4, addresses: 2, edges: 3, remembered: 1 });
    const text = readFileSync(file, 'utf8');
    expect(text).toContain(NAME);
    expect(text).toContain('Please ring back.');
    expect(text).not.toContain('Robin Example');
    expect(text).not.toContain(r.contactId(OTHER_PHONE));
    expect(lines(file).at(-1)).toMatchObject({ type: 'trailer', counts: { nodes: 4, keys: 2, edges: 3 } });
  });

  it('asked for over the API the file goes under the exports directory only', async () => {
    const r = await rig();
    await person(r, { id: 'person-a', phone: PHONE });
    const data = await r.open();
    const elsewhere = join(scratch(), 'x.jsonl');
    for (const to of [elsewhere, join(r.home, 'exports', '..', 'x.jsonl'), join(r.home, 'exports', 'a', 'x.jsonl')]) {
      await expect(data.exportKnowledge({ to, surface: 'api' })).rejects.toThrow(
        /directly under the exports directory/,
      );
      expect(existsSync(to)).toBe(false);
    }
    const good = join(r.home, 'exports', 'x.jsonl');
    expect(await data.exportKnowledge({ to: good, surface: 'mcp' })).toMatchObject({ counts: { nodes: 1 } });
    expect(statSync(join(r.home, 'exports')).mode & 0o777).toBe(0o700);
    expect(statSync(good).mode & 0o777).toBe(0o600);
    await data.close();
  });
});
