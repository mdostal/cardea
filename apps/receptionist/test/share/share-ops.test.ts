// S23.29, S23.30, S23.33, S23.34 and S23.36 (s23-setting-and-approval, PANT-3499): preparing shares, editing and
// dropping them, the audit that holds no lesson text, and install authority. A fake restater stands in for the judge
// model; the install's private index is real. Invented slugs, lessons and words only.
import type { FastifyInstance } from 'fastify';
import { describe, expect, it } from 'vitest';
import { createApiPlugin } from '../../src/control/api/plugin.js';
import { registerGuards } from '../../src/control/guards.js';
import { withReceptionistFile } from '../../src/core/meetings-access.js';
import { createTokenRecord, createTokenResolver } from '../../src/home/token.js';
import { createOperatorServer } from '../../src/http/operator.js';
import { operations } from '../../src/operations/index.js';
import { LESSON_FORMAT, type Lesson, lessonFileText, parseLessonFileText } from '../../src/share/lesson.js';
import { addShare, approveShare, readShare, withShareStore } from '../../src/share/store.js';
import type { Slug } from '../../src/store/slug.js';
import { bearer, captureLogger, TOKEN } from '../http/support.js';
import { CLEAN, STYLE_NOTE } from './fixtures.js';
import { shareHome } from './share-support.js';

// A sentence the studio keeps (a stored value of more than six words: only its runs of four are indexed).
const KEPT = 'We always say thanks and then wait quietly for the caller to finish speaking before we reply.';
// Each passes alone; read in order, the end of A and the start of B make the kept run "then wait quietly for".
const A = { ...STYLE_NOTE, text: 'Keep it short, then wait quietly.' } satisfies Lesson;
const B = { ...STYLE_NOTE, text: 'For the caller, one clear question at a time works best.' } satisfies Lesson;
// Holds a kept run on its own.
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

async function seedShare(home: string, id: string, lessons: readonly Lesson[], approve = false) {
  return withShareStore(home as never, async (store) => {
    const by = { at: 1, via: 'cli' };
    const hash = await addShare(
      store,
      {
        id,
        receptionist: 'studio',
        body: lessonFileText({ format: LESSON_FORMAT, share_id: id, lessons: [...lessons] }),
        kinds: [...new Set(lessons.map((l) => l.kind))],
        sources: [`src-${id}`],
      },
      by,
    );
    if (approve) expect(await approveShare(store, id, hash, by)).toBe(true);
    return hash;
  });
}

describe('S23.29 share.prepare', () => {
  it('is refused while the setting is off and prepares nothing', async () => {
    const s = await shareHome();
    s.fake.lessons = CLEAN.map((lesson, i) => ({ from: `v${i + 1}`, lesson }));
    const res = await s.api('share.prepare', { slug: 'studio' });
    expect(res.status).toBe(400);
    expect(res.body.error.message).toContain('Improve for others is off');
    expect(s.fake.skips).toEqual([]);
    expect(await s.registry('select count(*) as n from shares')).toEqual([{ n: 0 }]);
    await s.close();
  });

  it('stores what passes, at most five lessons a share, falls back to one lesson a file, and counts refusals', async () => {
    const s = await shareHome();
    await keep(s.h.home, KEPT);
    await s.switchOn();
    s.fake.lessons = [
      ...CLEAN.map((lesson, i) => ({ from: `v${i + 1}`, lesson })),
      { from: 'v6', lesson: A },
      { from: 'v7', lesson: B },
      { from: 'v8', lesson: C },
    ];
    s.fake.refused = 2;
    const res = await s.api('share.prepare', { slug: 'studio' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const out = res.body.data as { prepared: { id: string; hash: string }[]; refused: number; spent_cents: number };
    expect(out.prepared).toHaveLength(3);
    expect(out.refused).toBe(3);
    expect(out.spent_cents).toBe(3);

    const list = await s.list();
    expect(list.shares.map((share) => share.state)).toEqual(['waiting', 'waiting', 'waiting']);
    const texts = list.shares.map((share) => {
      const parsed = parseLessonFileText(share.file ?? '');
      if (!parsed.ok) throw new Error('unreadable share');
      expect(parsed.file.share_id).toBe(share.id);
      return parsed.file.lessons.map((l) => ('text' in l ? l.text : l.measure));
    });
    expect(texts.map((t) => t.length).sort()).toEqual([1, 1, 5]);
    expect(texts.flat()).toContain(A.text);
    expect(texts.flat()).toContain(B.text);
    expect(texts.flat()).not.toContain(C.text);
    // Each share id is fresh and none is the share id of another.
    expect(new Set(list.shares.map((share) => share.id)).size).toBe(3);

    // The candidates of every share are skipped next time: nothing new to share.
    const again = await s.cli(['share', 'prepare', 'studio']);
    expect(again.err).toBe('');
    expect(again.json.prepared).toEqual([]);
    expect(again.json.next).toBe('Nothing new to share yet.');
    expect(s.fake.skips[1]).toEqual(['v1', 'v2', 'v3', 'v4', 'v5', 'v6', 'v7']);
    await s.close();
  });

  it('stores nothing when the setting is switched off while the lessons are being worded', async () => {
    const s = await shareHome();
    await s.switchOn();
    s.fake.lessons = CLEAN.map((lesson, i) => ({ from: `v${i + 1}`, lesson }));
    s.fake.meanwhile = async () => {
      const off = await s.h.run(['share', 'set', 'off', '--yes'], { isTerminal: false });
      expect(off.err).toBe('');
    };
    const res = await s.api('share.prepare', { slug: 'studio' });
    expect(res.status).toBe(400);
    expect(res.body.error.message).toContain('Improve for others is off');
    expect(s.fake.skips).toHaveLength(1);
    expect(await s.registry('select count(*) as n from shares')).toEqual([{ n: 0 }]);
    expect(await s.registry('select action from share_audit order by id')).toEqual([
      { action: 'on' },
      { action: 'off' },
    ]);
    await s.close();
  });

  it('is the same operation at the CLI, over the API and over MCP', async () => {
    const s = await shareHome();
    await s.switchOn();
    s.fake.lessons = [{ from: 'v1', lesson: STYLE_NOTE }];
    expect((await s.tool('share.prepare', { slug: 'studio' })).body.data.prepared).toHaveLength(1);
    s.fake.lessons.push({ from: 'v2', lesson: CLEAN[0] as Lesson });
    expect((await s.cli(['share', 'prepare', 'studio'])).json.prepared).toHaveLength(1);
    expect(
      await s.registry<{ via: string }>("select via from share_audit where action = 'prepared' order by id"),
    ).toEqual([{ via: 'mcp' }, { via: 'cli' }]);
    await s.close();
  });
});

describe('S23.30 share.edit', () => {
  it('refuses an edit that fails the check by lesson, check, field and rule, and changes nothing', async () => {
    const s = await shareHome();
    const id = '00000000000000b1';
    const hash = await seedShare(s.h.home, id, [STYLE_NOTE]);
    for (const [text, layer] of [
      ['Greet them warmly for the studio.', 'private'],
      ['Read back 555 0100 slowly.', 'shape'],
      ['One line.\nTwo lines.', 'shape'],
    ] as const) {
      const res = await s.api('share.edit', { id, lesson: 1, text });
      expect(res.status, text).toBe(400);
      expect(res.body.error.message).toMatch(new RegExp(`lesson 1: ${layer} check, field text, rule \\w+`));
      // The refusal never echoes the words.
      expect(res.body.error.message).not.toContain(text.split(' ')[1]);
    }
    const share = await withShareStore(s.h.home, (store) => readShare(store, id));
    expect(share?.hash).toBe(hash);
    await s.close();
  });

  it('a passing edit of an approved share stores new bytes and a new hash and waits again', async () => {
    const s = await shareHome();
    const id = '00000000000000b2';
    const hash = await seedShare(s.h.home, id, [STYLE_NOTE], true);
    const res = await s.cli([
      'share',
      'edit',
      id,
      '--lesson',
      '1',
      '--text',
      'Say the next step in one short sentence, then stop.',
    ]);
    expect(res.err).toBe('');
    expect(res.json).toMatchObject({ id, state: 'waiting' });
    expect(res.json.hash).not.toBe(hash);
    expect(res.json.file).toContain('Say the next step in one short sentence, then stop.');
    const share = await withShareStore(s.h.home, (store) => readShare(store, id));
    expect(share).toMatchObject({ state: 'waiting', hash: res.json.hash, decidedAt: null });
    await s.close();
  });
});

describe('S23.33 share.drop', () => {
  it('deletes the file and keeps its candidates out of the next prepare', async () => {
    const s = await shareHome();
    await s.switchOn();
    s.fake.lessons = [{ from: 'v1', lesson: STYLE_NOTE }];
    const [made] = (await s.cli(['share', 'prepare', 'studio'])).json.prepared as { id: string }[];
    if (made === undefined) throw new Error('nothing prepared');
    const unconfirmed = await s.api('share.drop', { id: made.id });
    expect(unconfirmed.status).toBe(409);
    const dropped = await s.cli(['share', 'drop', made.id, '--yes'], { isTerminal: false });
    expect(dropped.err).toBe('');
    expect(dropped.json).toMatchObject({ id: made.id, state: 'dropped' });
    const share = (await s.list()).shares.find((one) => one.id === made.id);
    expect(share).toMatchObject({ state: 'dropped', file: null, hash: null });

    const again = await s.cli(['share', 'prepare', 'studio']);
    expect(again.json.prepared).toEqual([]);
    expect(s.fake.skips.at(-1)).toEqual(['v1']);
    await s.close();
  });
});

describe('S23.34 the audit holds no lesson text', () => {
  it('keeps ids, kinds, hashes and surfaces only, in share_audit, system_audit and approvals', async () => {
    const s = await shareHome();
    await s.switchOn();
    s.fake.lessons = [{ from: 'v1', lesson: STYLE_NOTE }];
    const [made] = (await s.cli(['share', 'prepare', 'studio'])).json.prepared as { id: string; hash: string }[];
    if (made === undefined) throw new Error('nothing prepared');
    const edited = await s.cli([
      'share',
      'edit',
      made.id,
      '--lesson',
      '1',
      '--text',
      'Keep the next step to one plain sentence.',
    ]);
    const pending = await s.api('share.approve', { id: made.id, hash: edited.json.hash });
    expect(pending.status).toBe(202);
    expect((await s.approve(pending.body.data.pending_approval.id)).err).toBe('');

    const words = [STYLE_NOTE.text, 'Keep the next step to one plain sentence.'];
    for (const table of ['share_audit', 'system_audit', 'approvals']) {
      const rows = JSON.stringify(await s.registry(`select * from ${table}`));
      for (const text of words) expect(rows, table).not.toContain(text.slice(0, 20));
    }
    const audit = await s.registry<{ action: string; share_id: string | null; kinds: string | null }>(
      'select action, share_id, kinds from share_audit order by id',
    );
    expect(audit).toEqual([
      { action: 'on', share_id: null, kinds: null },
      { action: 'prepared', share_id: made.id, kinds: 'style_note' },
      { action: 'edited', share_id: made.id, kinds: 'style_note' },
      { action: 'approved', share_id: made.id, kinds: 'style_note' },
    ]);
    await s.close();
  });
});

describe('S23.36 install authority', () => {
  it('a token limited to some receptionists is refused every share operation', async () => {
    const s = await shareHome();
    const id = '00000000000000c1';
    const hash = await seedShare(s.h.home, id, [STYLE_NOTE]);
    const { token } = createTokenRecord(s.h.home, {
      name: 'studio-only',
      scopes: ['read', 'read_sensitive', 'write'],
      receptionists: ['studio'],
    });
    const control = Object.assign(
      async (app: FastifyInstance) => {
        registerGuards(app, { bindHost: '127.0.0.1', env: {} });
        await app.register(
          createApiPlugin(operations, { home: s.h.home, services: s.services, approvals: s.approvals }),
        );
      },
      { [Symbol.for('skip-override')]: true },
    );
    const app = createOperatorServer({
      version: 'test',
      host: '127.0.0.1',
      port: 0,
      logger: captureLogger().log,
      api: {
        readToken: async () => TOKEN,
        resolveBearer: createTokenResolver(s.h.home),
        listReceptionists: async () => [],
      },
      control,
    });
    await app.ready();
    const calls: [string, object][] = [
      ['share.list', {}],
      ['share.set', { on: true }],
      ['share.prepare', { slug: 'studio' }],
      ['share.approve', { id, hash }],
      ['share.edit', { id, lesson: 1, text: 'Keep it short.' }],
      ['share.drop', { id, confirm: `Drop share ${id}: its file is deleted and its lessons are not prepared again.` }],
    ];
    for (const [name, payload] of calls) {
      const res = await app.inject({
        method: 'POST',
        url: `/api/v1/operations/${name}`,
        headers: { ...bearer(token.reveal()), 'content-type': 'application/json' },
        payload: JSON.stringify(payload),
      });
      expect(res.statusCode, name).toBe(403);
    }
    expect(await s.registry('select count(*) as n from approvals')).toEqual([{ n: 0 }]);
    const share = await withShareStore(s.h.home, (store) => readShare(store, id));
    expect(share).toMatchObject({ state: 'waiting', hash });
    await app.close();
    await s.close();
  });
});
