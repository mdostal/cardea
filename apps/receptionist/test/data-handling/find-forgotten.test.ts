// PANT-4255 (s42-find): forgetting a person, a passed period and a deleted meeting take the words out of the search,
// and a meeting stays until the operator sets a period; one that was set before is kept.
import { describe, expect, it } from 'vitest';
import { catchUpIndex, hasIndexWork } from '../../src/calls/find-index.js';
import { createCallRecordsAccess } from '../../src/calls/sqlite-store.js';
import { hasSomethingToExpire } from '../../src/core/data-handling.js';
import { BY, call, OTHER_PHONE, PHONE, person, RARE_WORD, type Rig, retentionSettings, rig } from './support.js';

const NOW = new Date('2026-06-30T12:00:00.000Z');
const daysAgo = (days: number) => new Date(NOW.getTime() - days * 86_400_000).toISOString();

const found = async (r: Rig, words: string) =>
  (
    await createCallRecordsAccess(r.store).conversations?.said({
      words,
      kinds: ['call', 'meeting', 'typed'],
      limit: 50,
    })
  )?.lines.map(({ callId, kind }) => `${callId} ${kind}`);

/** Notes, an action item and the operator's own note with the word, on a call of a meeting. */
async function noted(r: Rig, id: string, word: string, endedAt = daysAgo(1)): Promise<void> {
  await r.store.run(
    `insert into meetings (id, origin, event_uid, original_start, state, reason, created_at, sequence, starts_at,
       ends_at, platform, way_in, title, operator_attends, updated_at)
       values (?1, 'operator', ?1, ?2, 'ended', 'ended', ?2, 0, ?2, ?2, 'google_meet', 'none', ?3, 1, ?2)`,
    [`mt-${id}`, endedAt, `About ${word}`],
  );
  await r.store.run('update calls set meeting_id = ? where id = ?', [`mt-${id}`, id]);
  const actions = [
    { text: `Send the ${word}`, owner: 'operator', ownerName: null, kind: 'agreed', words: null, saidBy: null },
  ];
  await r.store.run("update call_notes set state = 'written', result = ? where call_id = ?", [
    JSON.stringify({ summary: `It was about ${word}.`, topics: [], actions }),
    id,
  ]);
  await r.store.run('insert into screen_notes (id, meeting_id, text, created_at) values (?, ?, ?, ?)', [
    `own-${id}`,
    `mt-${id}`,
    `Remember ${word}`,
    endedAt,
  ]);
}
const all = (id: string) => ['said', 'note', 'action', 'own_note'].map((kind) => `${id} ${kind}`);
const pastMeetings = async (r: Rig) =>
  (await r.store.all<{ id: string }>('select id from meetings order by id')).map(({ id }) => id);

describe('what is deleted is not found any more (PANT-4255)', () => {
  it('a forgotten person', async () => {
    const r = await rig();
    await person(r, { id: 'person-a', phone: PHONE });
    const mine = await call(r, 1, PHONE, { text: `About ${RARE_WORD}.` });
    const theirs = await call(r, 2, OTHER_PHONE, { text: `Also ${RARE_WORD}.` });
    await noted(r, mine, RARE_WORD);
    await catchUpIndex(r.store);
    expect((await found(r, RARE_WORD))?.sort()).toEqual([...all(mine), `${theirs} said`].sort());

    expect((await r.cli(['contacts', 'forget', 'studio', '--phone', PHONE])).code).toBe(0);
    expect(await found(r, RARE_WORD)).toEqual([`${theirs} said`]);
    expect(await r.store.all('select distinct call_id from find_lines')).toEqual([{ call_id: theirs }]);
    // The pieces are out of the index's pages too, without waiting for the service.
    expect(await hasIndexWork(r.store)).toBe(false);
  });

  it('a passed period, and a conversation that waits to be added when it passes', async () => {
    const r = await rig();
    const old = await call(r, 1, PHONE, { endedAt: daysAgo(40), text: `About ${RARE_WORD}.` });
    const recent = await call(r, 2, OTHER_PHONE, { endedAt: daysAgo(10), text: `Also ${RARE_WORD}.` });
    await noted(r, old, RARE_WORD, daysAgo(40));
    await catchUpIndex(r.store);
    const waiting = await call(r, 3, PHONE, { endedAt: daysAgo(50), text: `Later ${RARE_WORD}.` });
    await retentionSettings(r, { transcripts_days: 30 });
    const data = await r.open({ now: NOW });
    await data.retention({ dryRun: false }, BY);
    await data.close();
    await catchUpIndex(r.store);
    expect(await found(r, RARE_WORD)).toEqual([`${recent} said`]);
    expect(await r.store.get('select 1 from find_lines where call_id in (?, ?)', [old, waiting])).toBeUndefined();
  });
});

describe('how long a meeting stays (PANT-4255)', () => {
  it('until a period is set: title, transcript and notes', async () => {
    const r = await rig();
    const id = await call(r, 1, PHONE, { endedAt: daysAgo(400), text: `About ${RARE_WORD}.` });
    await noted(r, id, RARE_WORD, daysAgo(400));
    await catchUpIndex(r.store);
    expect(await hasSomethingToExpire(r.home, r.slug, NOW)).toBe(false);
    const data = await r.open({ now: NOW });
    const report = await data.retention({ dryRun: false }, BY);
    expect(report.meetings).toEqual({ keep_days: null, deleted: 0 });
    expect(await pastMeetings(r)).toEqual([`mt-${id}`]);
    expect((await found(r, RARE_WORD))?.sort()).toEqual(all(id).sort());

    // A period is a choice that is confirmed, and then works as before.
    const no = await r.cli(['settings', 'set', 'studio', 'meetings.keep_days', '30'], 'no');
    expect(no.code).toBe(1);
    expect(await pastMeetings(r)).toEqual([`mt-${id}`]);
    expect((await r.cli(['settings', 'set', 'studio', 'meetings.keep_days', '30'])).code).toBe(0);
    expect(await hasSomethingToExpire(r.home, r.slug, NOW)).toBe(true);
    expect((await data.retention({ dryRun: false }, BY)).meetings).toEqual({ keep_days: 30, deleted: 1 });
    expect(await pastMeetings(r)).toEqual([]);

    // Taking it off again asks nothing.
    const off = await r.cli(['settings', 'set', 'studio', 'meetings.keep_days', 'keep']);
    expect([off.code, off.asked]).toEqual([0, []]);
    const shown = await r.cli(['settings', 'show', 'studio', '--json']);
    const { settings } = JSON.parse(shown.out) as { settings: { setting: string; value: unknown }[] };
    expect(settings.find(({ setting }) => setting === 'meetings.keep_days')?.value).toBe('keep');
    await data.close();
  });
});
