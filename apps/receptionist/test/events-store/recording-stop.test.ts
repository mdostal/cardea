// UI.10: after the caller stops the recording, what was said is not stored with the call. The stop
// itself (`recording.state`) and `session.ended` are; the live view marks the unkept events.
import { describe, expect, it } from 'vitest';
import type { Slug } from '../../src/store/slug.js';
import { context, homeWith, invoke } from '../calls-store/fixtures.js';
import { SCENARIOS } from '../support/record-events.js';
import { beginCall, liveSetup, withLiveCalls } from './support.js';

const noFit = SCENARIOS.find((s) => s.name === 'no-fit-message') as (typeof SCENARIOS)[number];

type Read = { source: string; events: { seq: number; type: string; stored: boolean; untrusted: object }[] };

describe('recording stop (UI.10)', () => {
  it('text after a stop is not stored', async () => {
    const f = await homeWith(['studio']);
    const store = await f.stores.get(f.slugs.studio as Slug);
    const live = liveSetup();
    f.services = withLiveCalls(f, live);

    const run = await beginCall(live, store, noFit);
    await run.turn();
    await run.stopRecording();
    while (await run.turn());

    // Live, the events after the stop are shown but marked as not kept.
    const during = (await invoke(context(f), 'calls.events', { slug: 'studio', session_id: run.sessionId })) as Read;
    expect(during.source).toBe('live');
    const stopAt = during.events.find((e) => e.type === 'recording.state')?.seq as number;
    expect(stopAt).toBeGreaterThan(0);
    const unkept = during.events.filter((e) => !e.stored);
    expect(unkept.length).toBeGreaterThan(0);
    for (const e of unkept) {
      expect(e.seq).toBeGreaterThan(stopAt);
      expect(['turn.heard', 'reply.spoken']).toContain(e.type);
    }

    await run.finish();

    const rows = await store.all<{ seq: number; type: string; data_json: string; untrusted_json: string | null }>(
      'select seq, type, data_json, untrusted_json from call_events order by seq',
    );
    const types = rows.map((r) => r.type);
    expect(types).toContain('recording.state');
    expect(types.at(-1)).toBe('session.ended');
    // Nothing that carries what was said after the stop.
    const after = rows.filter((r) => r.seq > stopAt);
    expect(after.map((r) => r.type)).not.toContain('turn.heard');
    expect(after.map((r) => r.type)).not.toContain('reply.spoken');
    const stored = JSON.stringify(rows);
    for (const text of [...noFit.turns.slice(1), ...noFit.replies.slice(1)]) expect(stored).not.toContain(text);
    // Before the stop, the first turn is kept.
    expect(stored).toContain(noFit.turns[0]);
    // The message the caller left is kept with its call whatever the recording state.
    expect(types).toContain('message.taken');

    // Read back from the record: the same events, all kept.
    const back = (await invoke(context(f), 'calls.events', {
      slug: 'studio',
      call_id: run.sessionId,
      limit: 500,
    })) as Read;
    // The journal still holds the ended session during its grace time; past it the record answers.
    live.clock.advance(60_000);
    const fromStore = (await invoke(context(f), 'calls.events', {
      slug: 'studio',
      call_id: run.sessionId,
      limit: 500,
    })) as Read;
    expect(back.source).toBe('live');
    expect(fromStore.source).toBe('store');
    expect(fromStore.events.map((e) => `${e.seq} ${e.type}`)).toEqual(rows.map((r) => `${r.seq} ${r.type}`));
    expect(fromStore.events.every((e) => e.stored)).toBe(true);
  });
});
