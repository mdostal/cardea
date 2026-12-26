// S23.39, S23.41 and S23.43 (s23-export, PANT-3500): exporting an approved share as the exact bytes a person
// approved, the repository address a link is made for (protected, D41), and the audit of both, which holds no text,
// folder or address. Invented slugs, lessons, words and addresses only; no network.
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { withReceptionistFile } from '../../src/core/meetings-access.js';
import type { Lesson } from '../../src/share/lesson.js';
import { readShare, shareHash, withShareStore } from '../../src/share/store.js';
import type { Slug } from '../../src/store/slug.js';
import { CLEAN, STYLE_NOTE } from './fixtures.js';
import { personAtTerminal, seedShare, shareHome } from './share-support.js';

const REPO = 'example-org/lessons';

// A sentence the studio keeps; C holds its run "then wait quietly for" on its own.
const KEPT = 'We always say thanks and then wait quietly for the caller to finish speaking before we reply.';
const C = { ...STYLE_NOTE, text: 'Always then wait quietly for the caller to speak.' } satisfies Lesson;

async function keep(home: string, text: string) {
  const now = new Date().toISOString();
  await withReceptionistFile(home as never, 'studio' as Slug, (store) =>
    store.run('insert into kg_nodes (id, kind, title, created_at, updated_at) values (?, ?, ?, ?, ?)', [
      'kept-1',
      'note',
      text,
      now,
      now,
    ]),
  );
}

const scratch: string[] = [];
afterAll(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});
const folder = () => {
  const dir = mkdtempSync(join(tmpdir(), 'cardea-share-export-'));
  scratch.push(dir);
  return dir;
};

const exported = (home: string) => (existsSync(join(home, 'exports')) ? readdirSync(join(home, 'exports')) : []);
const bodyOf = async (home: string, id: string) =>
  (await withShareStore(home as never, (store) => readShare(store, id)))?.body as string;

describe('S23.39 share.export', () => {
  it('writes the exact approved bytes into exports/ at the CLI, and never over a file that exists', async () => {
    const s = await shareHome();
    await s.switchOn();
    const id = '00000000000000e1';
    const hash = await seedShare(s.h.home, id, CLEAN, true);
    const res = await s.cli(['share', 'export', id]);
    expect(res.err).toBe('');
    const path = join(s.h.home, 'exports', `lesson-${id}.yaml`);
    expect(res.json).toMatchObject({ id, hash });
    expect(readFileSync(res.json.path, 'utf8')).toBe(await bodyOf(s.h.home, id));
    expect(readFileSync(path, 'utf8')).toBe(res.json.file);
    expect(shareHash(readFileSync(path, 'utf8'))).toBe(hash);

    writeFileSync(path, 'a person changed this\n');
    const again = await s.cli(['share', 'export', id]);
    expect(again.code).not.toBe(0);
    expect(again.err).toContain('already exists');
    expect(readFileSync(path, 'utf8')).toBe('a person changed this\n');
    await s.close();
  });

  it('writes into the folder a person names at the CLI', async () => {
    const s = await shareHome();
    await s.switchOn();
    const id = '00000000000000e2';
    const hash = await seedShare(s.h.home, id, [STYLE_NOTE], true);
    const to = folder();
    const res = await s.cli(['share', 'export', id, '--to', to]);
    expect(res.err).toBe('');
    expect(readdirSync(to)).toEqual([`lesson-${id}.yaml`]);
    expect(shareHash(readFileSync(join(to, `lesson-${id}.yaml`), 'utf8'))).toBe(hash);
    expect(exported(s.h.home)).toEqual([]);
    await s.close();
  });

  it('over the API and MCP writes into exports/ only and refuses any other folder', async () => {
    const s = await shareHome();
    await s.switchOn();
    const id = '00000000000000e3';
    const hash = await seedShare(s.h.home, id, [STYLE_NOTE], true);
    const to = folder();
    const elsewhere = await s.api('share.export', { id, to });
    expect(elsewhere.status).toBe(400);
    expect(elsewhere.body.error.message).toContain('only into the exports folder');
    expect((await s.tool('share.export', { id, to })).isError).toBe(true);
    expect(readdirSync(to)).toEqual([]);

    const res = await s.api('share.export', { id });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data).toMatchObject({ id, hash });
    expect(exported(s.h.home)).toEqual([`lesson-${id}.yaml`]);
    // MCP is refused only because the file now exists: it never overwrites.
    const viaMcp = await s.tool('share.export', { id });
    expect(viaMcp.isError).toBe(true);
    expect(JSON.stringify(viaMcp.body)).toContain('already exists');
    await s.close();
  });

  it('refuses a waiting, dropped or unknown share, the setting off and bytes that lost their hash; nothing is written', async () => {
    const s = await shareHome();
    const approved = '00000000000000e4';
    await seedShare(s.h.home, approved, [STYLE_NOTE], true);
    const off = await s.api('share.export', { id: approved });
    expect(off.status).toBe(400);
    expect(off.body.error.message).toContain('Improve for others is off');

    await s.switchOn();
    const waiting = '00000000000000e5';
    await seedShare(s.h.home, waiting, [STYLE_NOTE]);
    const dropped = '00000000000000e6';
    await seedShare(s.h.home, dropped, [STYLE_NOTE], true);
    expect((await s.cli(['share', 'drop', dropped, '--yes'])).err).toBe('');
    for (const id of [waiting, dropped, '00000000000000ff']) {
      const res = await s.api('share.export', { id });
      expect(res.status, id).toBe(400);
      expect(res.body.error.message, id).toMatch(/not approved|no such share/);
    }

    // The stored bytes are changed behind the store's back: their hash is no longer the approved one.
    await withShareStore(s.h.home, (store) =>
      store.run('update shares set body = ? where id = ?', [
        STYLE_NOTE.text.replace('one sentence', 'two sentences'),
        approved,
      ]),
    );
    const changed = await s.cli(['share', 'export', approved]);
    expect(changed.code).not.toBe(0);
    expect(changed.err).toContain('no longer has the hash');
    expect(exported(s.h.home)).toEqual([]);
    expect(await s.registry("select count(*) as n from share_audit where action = 'exported'")).toEqual([{ n: 0 }]);
    await s.close();
  });

  it('refuses a file the check now refuses with the layer, field and rule, never the text', async () => {
    const s = await shareHome();
    await s.switchOn();
    const id = '00000000000000e7';
    await seedShare(s.h.home, id, [C], true);
    // The install learns the sentence after the share was approved.
    await keep(s.h.home, KEPT);
    const res = await s.api('share.export', { id });
    expect(res.status).toBe(400);
    expect(res.body.error.message).toMatch(/lesson 1: private check, field text, rule \w+/);
    expect(res.body.error.message).not.toContain('quietly');
    expect(exported(s.h.home)).toEqual([]);
    await s.close();
  });
});

describe('S23.41 share.repository', () => {
  it('is unset on a new install, and takes owner/name only', async () => {
    const s = await shareHome();
    expect((await s.list()).repository).toBeNull();
    for (const repository of [
      'https://github.com/example-org/lessons',
      'github.com/example-org/lessons',
      'example-org/lessons/issues',
      'example org/lessons',
      'example-org',
      '-example/lessons',
      'example-org/..',
      ['git', 'github.com:example-org/lessons'].join('@'),
    ]) {
      const res = await s.api('share.repository', { repository });
      expect(res.status, repository).toBe(400);
    }
    expect(await s.registry('select count(*) as n from approvals')).toEqual([{ n: 0 }]);
    expect((await s.list()).repository).toBeNull();
    await s.close();
  });

  it('over the API and MCP only makes a pending approval, which cardea approve applies', async () => {
    const s = await shareHome();
    const viaMcp = await s.tool('share.repository', { repository: REPO });
    expect(viaMcp.body.data.pending_approval.summary).toContain(REPO);
    const viaApi = await s.api('share.repository', { repository: REPO });
    expect(viaApi.status, JSON.stringify(viaApi.body)).toBe(202);
    expect((await s.list()).repository).toBeNull();

    const approved = await s.approve(viaApi.body.data.pending_approval.id);
    expect(approved.err).toBe('');
    expect(approved.shown).toContain(REPO);
    expect((await s.list()).repository).toBe(REPO);
    await s.close();
  });

  it('at the CLI a script is refused and a person at a terminal sets it; clearing takes effect at once', async () => {
    const s = await shareHome();
    const scripted = await s.h.run(['share', 'repository', REPO, '--yes'], { isTerminal: false });
    expect(scripted.code).not.toBe(0);
    expect((await s.list()).repository).toBeNull();

    const person = personAtTerminal();
    const res = await s.h.run(['share', 'repository', REPO], person.opts);
    expect(res.err).toBe('');
    expect(person.seen.join('\n')).toContain(REPO);
    expect((await s.list()).repository).toBe(REPO);

    const cleared = await s.cli(['share', 'repository', '--clear', '--yes']);
    expect(cleared.err).toBe('');
    expect(cleared.json).toMatchObject({ repository: null });
    expect((await s.list()).repository).toBeNull();

    expect((await s.h.run(['share', 'repository', REPO], personAtTerminal().opts)).err).toBe('');
    const viaApi = await s.api('share.repository', { clear: true });
    expect(viaApi.status).toBe(200);
    expect((await s.list()).repository).toBeNull();
    await s.close();
  });
});

describe('S23.43 the export audit', () => {
  it('records exported and repository with ids, kinds, hash and surface, never text, folder or address', async () => {
    const s = await shareHome();
    await s.switchOn();
    expect((await s.h.run(['share', 'repository', REPO], personAtTerminal().opts)).err).toBe('');
    const id = '00000000000000e8';
    const hash = await seedShare(s.h.home, id, [STYLE_NOTE], true);
    const to = folder();
    expect((await s.cli(['share', 'export', id, '--to', to])).err).toBe('');
    expect((await s.api('share.export', { id })).status).toBe(200);

    const rows = await s.registry<Record<string, unknown>>(
      "select action, share_id, kinds, hash, via from share_audit where action in ('exported', 'repository') order by id",
    );
    expect(rows).toEqual([
      { action: 'repository', share_id: null, kinds: null, hash: null, via: 'cli' },
      { action: 'exported', share_id: id, kinds: 'style_note', hash, via: 'cli' },
      { action: 'exported', share_id: id, kinds: 'style_note', hash, via: 'api' },
    ]);
    const audit = JSON.stringify(await s.registry('select * from share_audit'));
    expect(audit).not.toContain('next step');
    expect(audit).not.toContain(to);
    expect(audit).not.toContain('exports');
    expect(audit).not.toContain('example-org');
    await s.close();
  });
});
