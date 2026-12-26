// S23.31 (s23-setting-and-approval, PANT-3499, D41, D93): approving one share by the hash of the bytes a person read.
// Over the API and MCP it only makes a pending approval naming the share and its hash; at the CLI a script is refused
// and a person reads the whole file before typing yes; an approval whose share changed after it was asked for is
// rejected. Invented slugs and lessons only.
import { describe, expect, it } from 'vitest';
import { LESSON_FORMAT, type Lesson, lessonFileText } from '../../src/share/lesson.js';
import { addShare, readShare, withShareStore } from '../../src/share/store.js';
import { CLEAN, STYLE_NOTE } from './fixtures.js';
import { personAtTerminal, shareHome } from './share-support.js';

async function seedShare(home: string, id: string, lessons: readonly Lesson[]) {
  return withShareStore(home as never, (store) =>
    addShare(
      store,
      {
        id,
        receptionist: 'studio',
        body: lessonFileText({ format: LESSON_FORMAT, share_id: id, lessons: [...lessons] }),
        kinds: [...new Set(lessons.map((l) => l.kind))],
        sources: [`src-${id}`],
      },
      { at: 1, via: 'cli' },
    ),
  );
}

const stateOf = async (home: string, id: string) =>
  (await withShareStore(home as never, (s) => readShare(s, id)))?.state;

describe('S23.31 share.approve', () => {
  it('over the API and MCP with its hash only makes a pending approval naming the share and the hash', async () => {
    const s = await shareHome();
    const id = '00000000000000d1';
    const hash = await seedShare(s.h.home, id, [STYLE_NOTE]);
    const summary = `Approve share ${id} with hash ${hash} for improve for others`;

    const viaApi = await s.api('share.approve', { id, hash });
    expect(viaApi.status, JSON.stringify(viaApi.body)).toBe(202);
    expect(viaApi.body.data.pending_approval.summary).toBe(summary);
    const viaMcp = await s.tool('share.approve', { id, hash });
    expect(viaMcp.body.data.pending_approval.summary).toBe(summary);
    expect(await stateOf(s.h.home, id)).toBe('waiting');

    // The person at the terminal reads the line above the share and the whole file, then types the code back.
    const approved = await s.approve(viaApi.body.data.pending_approval.id);
    expect(approved.err).toBe('');
    expect(approved.shown).toContain('This text will be public on GitHub under your own account.');
    expect(approved.shown).toContain(STYLE_NOTE.text);
    expect(approved.shown).toContain(`hash ${hash}`);
    expect(await stateOf(s.h.home, id)).toBe('approved');
    expect(
      await s.registry<{ action: string; hash: string; via: string }>(
        "select action, hash, via from share_audit where action = 'approved'",
      ),
    ).toEqual([{ action: 'approved', hash, via: 'api' }]);
    await s.close();
  });

  it('without its hash, with another hash or for a share that is not waiting it is refused and nothing is asked', async () => {
    const s = await shareHome();
    const id = '00000000000000d2';
    await seedShare(s.h.home, id, [STYLE_NOTE]);
    const noHash = await s.api('share.approve', { id });
    expect(noHash.status).toBe(400);
    expect(noHash.body.error.message).toContain('Pass the hash shown with the share');
    const other = await s.api('share.approve', { id, hash: 'b'.repeat(64) });
    expect(other.status).toBe(400);
    expect(other.body.error.message).toContain('changed since that hash was shown');
    const missing = await s.api('share.approve', { id: '00000000000000ff', hash: 'b'.repeat(64) });
    expect(missing.status).toBe(400);
    const viaMcp = await s.tool('share.approve', { id });
    expect(viaMcp.isError).toBe(true);
    expect(await s.registry('select count(*) as n from approvals')).toEqual([{ n: 0 }]);
    expect(await stateOf(s.h.home, id)).toBe('waiting');
    await s.close();
  });

  it('at the CLI a script is refused and a person sees the full file before typing yes', async () => {
    const s = await shareHome();
    const id = '00000000000000d3';
    const hash = await seedShare(s.h.home, id, CLEAN);
    const scripted = await s.h.run(['share', 'approve', id, '--yes'], { isTerminal: false });
    expect(scripted.code).not.toBe(0);
    expect(scripted.err).toContain('--yes does not apply');
    expect(await stateOf(s.h.home, id)).toBe('waiting');

    const person = personAtTerminal();
    const res = await s.h.run(['share', 'approve', id, '--hash', hash], person.opts);
    expect(res.err).toBe('');
    const seen = person.seen.join('\n');
    expect(seen).toContain('This text will be public on GitHub under your own account.');
    for (const lesson of CLEAN) if ('text' in lesson) expect(seen).toContain(lesson.text);
    expect(seen).toContain(`hash ${hash}`);
    expect(seen).toContain('Type yes to confirm.');
    expect(await stateOf(s.h.home, id)).toBe('approved');
    await s.close();
  });

  it('an approval whose share was edited after it was asked for is rejected and changes nothing', async () => {
    const s = await shareHome();
    const id = '00000000000000d4';
    const hash = await seedShare(s.h.home, id, [STYLE_NOTE]);
    const pending = await s.api('share.approve', { id, hash });
    expect(pending.status).toBe(202);
    const edited = await s.cli(['share', 'edit', id, '--lesson', '1', '--text', 'Name the next step, then stop.']);
    expect(edited.err).toBe('');

    const res = await s.approve(pending.body.data.pending_approval.id);
    expect(res.code).not.toBe(0);
    const share = await withShareStore(s.h.home, (store) => readShare(store, id));
    expect(share).toMatchObject({ state: 'waiting', hash: edited.json.hash });
    const [row] = await s.registry<{ status: string }>('select status from approvals');
    expect(row?.status).not.toBe('applied');
    expect(await s.registry("select count(*) as n from share_audit where action = 'approved'")).toEqual([{ n: 0 }]);
    await s.close();
  });

  it('one call approves one share: the input takes one id, and approving one leaves the others waiting', async () => {
    const s = await shareHome();
    const one = '00000000000000d5';
    const two = '00000000000000d6';
    const hash = await seedShare(s.h.home, one, [STYLE_NOTE]);
    await seedShare(s.h.home, two, [STYLE_NOTE]);
    const many = await s.api('share.approve', { id: [one, two], hash });
    expect(many.status).toBe(400);
    const all = await s.api('share.approve', { id: one, hash, all: true });
    expect(all.status).toBe(400);
    const pending = await s.api('share.approve', { id: one, hash });
    expect((await s.approve(pending.body.data.pending_approval.id)).err).toBe('');
    expect(await stateOf(s.h.home, one)).toBe('approved');
    expect(await stateOf(s.h.home, two)).toBe('waiting');
    await s.close();
  });
});
