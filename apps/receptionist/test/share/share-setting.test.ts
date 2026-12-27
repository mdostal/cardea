// S23.28 (s23-setting-and-approval, PANT-3499, D41, D110): the install-wide setting `share.improve_for_others`. Off on a
// new install; switching it on over the API or MCP only makes a pending approval, a script at the CLI cannot switch it
// on, a person typing yes at a terminal can, and a pending approval applies after `cardea approve <id>` with its code.
// Switching off takes effect at once and deletes every share not approved. Invented slugs and lessons only.
import { describe, expect, it } from 'vitest';
import { LESSON_FORMAT, lessonFileText } from '../../src/share/lesson.js';
import { addShare, approveShare, listShares, readShareOn, withShareStore } from '../../src/share/store.js';
import { STYLE_NOTE } from './fixtures.js';
import { personAtTerminal, shareHome } from './share-support.js';

const isOn = (home: string) => withShareStore(home as never, readShareOn);

async function seedShares(home: string) {
  return withShareStore(home as never, async (store) => {
    const by = { at: 1, via: 'cli' };
    const body = (id: string) => lessonFileText({ format: LESSON_FORMAT, share_id: id, lessons: [STYLE_NOTE] });
    const one = { id: '00000000000000a1', receptionist: 'studio', kinds: ['style_note' as const] };
    const two = { id: '00000000000000a2', receptionist: 'studio', kinds: ['style_note' as const] };
    await addShare(store, { ...one, body: body(one.id), sources: ['v1'] }, by);
    const hash = await addShare(store, { ...two, body: body(two.id), sources: ['v2'] }, by);
    expect(await approveShare(store, two.id, hash, by)).toBe(true);
    return { waiting: one.id, approved: two.id };
  });
}

describe('S23.28 the setting share.improve_for_others', () => {
  it('is off on a new install, and the API and MCP only make a pending approval to switch it on', async () => {
    const s = await shareHome();
    expect(await isOn(s.h.home)).toBe(false);
    expect((await s.list()).on).toBe(false);

    const viaApi = await s.api('share.set', { on: true });
    expect(viaApi.status, JSON.stringify(viaApi.body)).toBe(202);
    const pending = viaApi.body.data.pending_approval as { id: string; summary: string };
    expect(pending.summary).toBe('Switch improve for others on for this install');
    // Even with the change described word for word, it only waits.
    const described = await s.api('share.set', { on: 'on', confirm: pending.summary });
    expect(described.status).toBe(202);
    const viaMcp = await s.tool('share.set', { on: true });
    expect(viaMcp.body).toMatchObject({ data: { pending_approval: { summary: pending.summary } } });
    expect(await isOn(s.h.home)).toBe(false);

    // The person at the terminal reads the help and types the code back; only then it is on.
    const approved = await s.approve(pending.id);
    expect(approved.err).toBe('');
    expect(approved.shown).toContain('Cardea sends nothing itself.');
    expect(await isOn(s.h.home)).toBe(true);
    const [row] = await s.registry<{ approval_id: string | null }>('select approval_id from share_config');
    expect(row?.approval_id).toBe(pending.id);
    expect(
      await s.registry<{ action: string; via: string; approval_id: string | null }>(
        'select action, via, approval_id from share_audit',
      ),
    ).toEqual([{ action: 'on', via: 'api', approval_id: pending.id }]);
    await s.close();
  });

  it('at the CLI a script is refused and a person typing yes at a terminal switches it on', async () => {
    const s = await shareHome();
    const scripted = await s.h.run(['share', 'set', 'on', '--yes'], { isTerminal: false });
    expect(scripted.code).not.toBe(0);
    expect(scripted.err).toContain('--yes does not apply');
    // A script with a confirm hook but no terminal is refused the same way.
    const hooked = await s.h.run(['share', 'set', 'on', '--yes'], { confirm: async () => true });
    expect(hooked.code).not.toBe(0);
    expect(await isOn(s.h.home)).toBe(false);

    const person = personAtTerminal();
    const res = await s.h.run(['share', 'set', 'on'], person.opts);
    expect(res.err).toBe('');
    expect(person.seen.join('\n')).toContain('What never leaves');
    expect(await isOn(s.h.home)).toBe(true);
    expect(await s.registry('select action, via from share_audit')).toEqual([{ action: 'on', via: 'cli' }]);
    await s.close();
  });

  it('switching off takes effect at once, with a scriptable confirmation, and deletes every share not approved', async () => {
    const s = await shareHome();
    await s.switchOn();
    const ids = await seedShares(s.h.home);

    // Over the API it needs only its confirmation, no approval.
    const unconfirmed = await s.api('share.set', { on: false });
    expect(unconfirmed.status).toBe(409);
    expect(unconfirmed.body.error.code).toBe('confirm_required');
    expect(await isOn(s.h.home)).toBe(true);
    const off = await s.api('share.set', {
      on: false,
      confirm: 'Switch improve for others off: every share not approved is deleted.',
    });
    expect(off.status, JSON.stringify(off.body)).toBe(200);
    expect(off.body.data).toMatchObject({ on: false, changed: true, deleted: 1 });
    expect(await isOn(s.h.home)).toBe(false);
    const left = await withShareStore(s.h.home, listShares);
    expect(left.map((share) => [share.id, share.state])).toEqual([[ids.approved, 'approved']]);
    expect(await s.registry('select count(*) as n from approvals')).toEqual([{ n: 0 }]);

    // At the CLI a script switches it off with --yes.
    await s.switchOn();
    const scripted = await s.h.run(['share', 'set', 'off', '--yes'], { isTerminal: false });
    expect(scripted.err).toBe('');
    expect(await isOn(s.h.home)).toBe(false);
    expect((await s.registry<{ action: string }>('select action from share_audit')).map((r) => r.action)).toEqual([
      'on',
      'prepared',
      'prepared',
      'approved',
      'off',
      'on',
      'off',
    ]);
    await s.close();
  });
});
