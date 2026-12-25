// PANT-3316: the improvement loop's history and proposals in the receptionist's database. A version writes the
// settings, one audit row per key (the key only, never the drafted text) and its row together; undo puts back
// what it found, and is refused once a later change touched the same key. A proposal is accepted as a version, or
// goes stale when its setting changed since. Invented wording only.
import { describe, expect, it } from 'vitest';
import { ImproveUndoError } from '../../src/core/improve.js';
import { improveStore } from '../../src/settings/improve-store.js';
import { ReceptionistStores } from '../../src/store/receptionist-store.js';
import { openSystemStore } from '../../src/store/system-store.js';
import { settingsHome } from '../settings/helpers.js';
import { onCleanup, slug } from '../store/fixtures.js';

const NOTE = 'Keep each reply to one short sentence.';
const OTHER = 'Name the next step before asking anything.';

async function opened() {
  const h = await settingsHome();
  const registry = await openSystemStore(h.home);
  const stores = new ReceptionistStores(h.home, registry);
  onCleanup(async () => {
    await stores.closeAll();
    await registry.close();
  });
  const store = await stores.get(slug('studio'));
  return { h, store };
}

const change = (after: unknown, before?: unknown) => ({
  key: 'improve.style_notes',
  kind: 'style_notes' as const,
  before,
  after,
  why: 'Shorter replies kept the caller on track.',
  area: 'moving_on' as const,
  from: 52,
  to: 66,
});

describe('PANT-3316 improve store', () => {
  it('applies a version with the settings, its audit rows and its row, and undoes it', async () => {
    const { h, store } = await opened();
    const history = improveStore(store, { actor: 'system', via: 'cli' }, 'call-1');
    expect(await history.read()).toEqual({});

    const version = await history.apply({ 'improve.style_notes': [NOTE] });
    expect(version).toEqual({
      id: 'v1',
      before: { 'improve.style_notes': undefined },
      after: { 'improve.style_notes': [NOTE] },
    });
    expect(await history.read()).toEqual({ 'improve.style_notes': [NOTE] });
    expect(((await h.stored('studio')).document as { improve: unknown }).improve).toEqual({ style_notes: [NOTE] });
    const rows = (await h.audit('studio')).filter((row) => row.setting_key === 'improve.style_notes');
    expect(rows).toEqual([
      expect.objectContaining({ actor: 'system', surface: 'cli', from_value: null, to_value: null }),
    ]);
    expect(JSON.stringify(await h.audit('studio'))).not.toContain(NOTE);

    expect(await history.undo('v1')).toEqual({});
    expect(await history.read()).toEqual({});
    expect((await history.versions())[0]).toMatchObject({ id: 'v1', callId: 'call-1', undoneAt: expect.any(String) });
    await expect(history.undo('v1')).rejects.toThrow(ImproveUndoError);
    await expect(history.undo('v9')).rejects.toThrow(/no applied change v9/);
  });

  it('refuses an undo once a later change touched the same key, and a key the loop does not change', async () => {
    const { store } = await opened();
    const history = improveStore(store, { actor: 'system', via: 'cli' });
    await history.apply({ 'improve.style_notes': [NOTE] });
    await history.apply({ 'improve.style_notes': [NOTE, OTHER] });
    await expect(history.undo('v1')).rejects.toThrow(/improve\.style_notes changed again after v1/);
    expect(await history.undo('v2')).toEqual({ 'improve.style_notes': [NOTE] });
    expect(await history.undo('v1')).toEqual({});
    await expect(history.apply({ 'response_rules.may_respond': true })).rejects.toThrow(/not a setting/);
  });

  // PR #460 review finding 4: saving the settings writes an example's keys in the schema's order, so a version whose
  // value had them in another order must still undo.
  it('undoes a version whose value was saved with its keys in another order', async () => {
    const { h, store } = await opened();
    const history = improveStore(store, { actor: 'system', via: 'cli' }, 'call-1');
    const example = { text: 'Book a short call about a quote.', level: 'public' };
    await history.apply({ 'persona.examples': [example] });
    const saved = ((await h.stored('studio')).document as { persona: { examples: object[] } }).persona.examples;
    expect(Object.keys(saved[0] ?? {})).toEqual(['level', 'text']);
    expect(await history.undo('v1')).toEqual({});
    expect(await history.read()).toEqual({});
  });

  it('accepts a pending proposal as a version, and marks one stale when its setting changed since', async () => {
    const { store } = await opened();
    const history = improveStore(store, { actor: 'operator', via: 'api' }, 'call-2');
    await history.proposals.add({ change: change([NOTE]), receptionistSlug: 'studio' });
    await history.proposals.add({ change: change([OTHER]), receptionistSlug: 'studio' });
    expect((await history.proposals.list('pending')).map((p) => p.id)).toEqual(['p1', 'p2']);
    expect(await history.proposals.get('p1')).toMatchObject({ callId: 'call-2', change: change([NOTE]) });

    const accepted = await history.proposals.accept('p1');
    expect(accepted).toEqual({ ok: true, version: expect.objectContaining({ id: 'v1' }) });
    expect(await history.read()).toEqual({ 'improve.style_notes': [NOTE] });
    expect(await history.proposals.get('p1')).toMatchObject({ status: 'accepted', version: 'v1' });

    expect(await history.proposals.accept('p2')).toEqual({
      ok: false,
      reason: expect.stringMatching(/changed since p2/),
    });
    expect(await history.proposals.get('p2')).toMatchObject({ status: 'stale' });
    expect(await history.proposals.accept('p1')).toEqual({ ok: false, reason: 'p1 is already accepted.' });
    expect(await history.proposals.accept('p7')).toEqual({ ok: false, reason: 'There is no proposal p7.' });
  });

  it('S23.14: a version records what it was kept for, from an auto change and from an accepted proposal', async () => {
    const { store } = await opened();
    const history = improveStore(store, { actor: 'system', via: 'cli' }, 'call-3');
    const auto = await history.apply({ 'improve.style_notes': [NOTE] }, { area: 'moving_on', from: 52, to: 66 });
    expect(auto.kept).toEqual({ area: 'moving_on', from: 52, to: 66 });

    await history.proposals.add({ change: change([NOTE, OTHER], [NOTE]), receptionistSlug: 'studio' });
    const accepted = await history.proposals.accept('p1');
    expect(accepted).toMatchObject({ ok: true, version: { id: 'v2', kept: { area: 'moving_on', from: 52, to: 66 } } });

    // By hand (an approved protected change, say): nothing kept.
    const byHand = await history.apply({ 'improve.question_order': ['purpose'] });
    expect(byHand).not.toHaveProperty('kept');

    const versions = await history.versions();
    expect(versions.map((v) => v.kept)).toEqual([
      { area: 'moving_on', from: 52, to: 66 },
      { area: 'moving_on', from: 52, to: 66 },
      undefined,
    ]);
    expect(versions[2]).not.toHaveProperty('kept');
  });

  it('S23.14: a version written before the area was kept reads back with none', async () => {
    const { store } = await opened();
    await store.run(
      `insert into improve_versions (id, seq, call_id, created_at, before_json, after_json)
       values ('v1', 1, 'call-old', '2026-11-01T00:00:00.000Z', '{"improve.style_notes":null}', ?)`,
      [JSON.stringify({ 'improve.style_notes': [NOTE] })],
    );
    const [old] = await improveStore(store, { actor: 'system', via: 'cli' }).versions();
    expect(old).toMatchObject({ id: 'v1', callId: 'call-old' });
    expect(old).not.toHaveProperty('kept');
  });
});
