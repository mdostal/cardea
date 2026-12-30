// PANT-3747 (D157): the number a caller rang from lives and goes with the call: "forget this person" removes it with
// the call, and the retention sweep takes it with the transcript while the line and the outcome stay.
import { describe, expect, it } from 'vitest';
import { BY, bytesUnder, call, OTHER_PHONE, PHONE, type Rig, retentionSettings, rig } from './support.js';

const NOW = new Date('2026-06-30T12:00:00.000Z');
const daysAgo = (days: number) => new Date(NOW.getTime() - days * 86_400_000).toISOString();

const numbered = (r: Rig, id: string, number: string) =>
  r.store.run(`update calls set caller_number = ?, number_withheld = 0, line_id = 'ln_a1' where id = ?`, [number, id]);
const kept = (r: Rig) =>
  r.store.all('select caller_number, listed_name, number_withheld, line_id from calls order by id');

describe('the number of a call, erased (PANT-3747)', () => {
  it('forgetting a person removes it from the file, and leaves another caller theirs', async () => {
    const r = await rig();
    await numbered(r, await call(r, 1, PHONE), PHONE);
    await numbered(r, await call(r, 2, OTHER_PHONE), OTHER_PHONE);
    const { code } = await r.cli(['contacts', 'forget', 'studio', '--phone', PHONE, '--json']);
    expect(code).toBe(0);
    expect(await kept(r)).toEqual([
      { caller_number: OTHER_PHONE, listed_name: null, number_withheld: 0, line_id: 'ln_a1' },
    ]);
    for (const file of bytesUnder(r.dir)) expect(file.text, file.path).not.toContain(PHONE);
  });

  it('it goes with the transcript when its period is over, with the listed name; the line stays', async () => {
    const r = await rig();
    const old = await call(r, 1, PHONE, { endedAt: daysAgo(40) });
    await numbered(r, old, PHONE);
    await r.store.run(`update calls set listed_name = 'EXAMPLE STUDIO' where id = ?`, [old]);
    // Nothing but a number left to forget: a missed call has no words.
    const missed = await call(r, 2, PHONE, { endedAt: daysAgo(39) });
    await numbered(r, missed, PHONE);
    await r.store.run('update calls set summary = null where id = ?', [missed]);
    await r.store.run('delete from call_turns where call_id = ?', [missed]);
    await r.store.run('delete from call_events where call_id = ?', [missed]);
    await numbered(r, await call(r, 3, OTHER_PHONE, { endedAt: daysAgo(10) }), OTHER_PHONE);
    await retentionSettings(r, { transcripts_days: 30 });
    const data = await r.open({ now: NOW });
    expect((await data.retention({ dryRun: true }, BY)).transcripts.calls).toBe(2);
    await data.retention({ dryRun: false }, BY);
    const gone = { caller_number: null, listed_name: null, number_withheld: 0, line_id: 'ln_a1' };
    expect(await kept(r)).toEqual([gone, gone, { ...gone, caller_number: OTHER_PHONE }]);
    // Once is enough: nothing of them is due again.
    expect((await data.retention({ dryRun: true }, BY)).transcripts.calls).toBe(0);
    await data.close();
  });
});
