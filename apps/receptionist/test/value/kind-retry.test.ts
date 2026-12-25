// PANT-3457: a request kind that could not be worked out (the model failed, timed out, or none was set up)
// is asked again on later sweeps with a growing wait and a small limit on calls. An `unknown` the model
// itself answered is kept while the request text is the same. Placeholder data only.
import type { LlmAdapter } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { KIND_RETRY_BASE_MS, KIND_TRY_LIMIT, rateBooking, sweepValue } from '../../src/value/service.js';
import { ratingHistory, readKindTries } from '../../src/value/store.js';
import { kindModel, valueDb } from './fixtures.js';

/** A model that fails its first `failures` calls, then answers `kind`. */
function flakyModel(failures: number, kind = 'buy') {
  const requests: unknown[] = [];
  const llm: LlmAdapter & { requests: unknown[] } = {
    id: 'llm.openai',
    requests,
    async generate(req: unknown) {
      requests.push(req);
      if (requests.length <= failures) throw new Error('model down');
      return { value: { kind }, usage: { inputTokens: 1, outputTokens: 1 }, finishReason: 'stop', model: 'fake' };
    },
  } as never;
  return llm;
}

function clock(start = Date.parse('2099-01-01T00:00:00.000Z')) {
  let t = start;
  return {
    now: () => new Date(t),
    advance(ms: number) {
      t += ms;
    },
  };
}

const ref = (id: string) => ({ kind: 'booking' as const, channel: '', id });

describe('PANT-3457: a kind that could not be worked out is asked again', () => {
  it('a model that fails once and then answers gives the item its kind and a new rating version', async () => {
    const v = await valueDb();
    const id = await v.booking();
    const c = clock();
    const llm = flakyModel(1);
    expect(await sweepValue(v.db, { llm, now: c.now })).toBe(1);
    expect((await ratingHistory(v.db, ref(id)))[0]?.kind).toBe('unknown');
    // Before the wait is over the kind is not asked again.
    c.advance(KIND_RETRY_BASE_MS - 1000);
    expect(await sweepValue(v.db, { llm, now: c.now })).toBe(0);
    expect(llm.requests).toHaveLength(1);
    c.advance(1000);
    expect(await sweepValue(v.db, { llm, now: c.now })).toBe(1);
    expect(llm.requests).toHaveLength(2);
    const history = await ratingHistory(v.db, ref(id));
    expect(history.map((r) => [r.version, r.kind])).toEqual([
      [2, 'buy'],
      [1, 'unknown'],
    ]);
    expect(await readKindTries(v.db, ref(id))).toBeNull();
    // Answered: no further calls while the text is the same.
    c.advance(24 * 3600 * 1000);
    expect(await sweepValue(v.db, { llm, now: c.now })).toBe(0);
    expect(llm.requests).toHaveLength(2);
  });

  it('a model that always fails is called no more than the limit, however many sweeps run', async () => {
    const v = await valueDb();
    const id = await v.booking();
    const c = clock();
    const llm = kindModel('throw');
    for (let i = 0; i < 40; i++) {
      await sweepValue(v.db, { llm, now: c.now });
      c.advance(KIND_RETRY_BASE_MS * 4);
    }
    expect(llm.requests).toHaveLength(KIND_TRY_LIMIT);
    expect(await readKindTries(v.db, ref(id))).toMatchObject({ failures: KIND_TRY_LIMIT });
    expect(await ratingHistory(v.db, ref(id))).toHaveLength(1);
  });

  it('the wait grows after each failed call', async () => {
    const v = await valueDb();
    const id = await v.booking();
    const c = clock();
    const llm = kindModel('throw');
    await rateBooking(v.db, id, { llm, now: c.now });
    const waits: number[] = [];
    let last = c.now().getTime();
    for (let n = 1; n < KIND_TRY_LIMIT; n++) {
      const tries = await readKindTries(v.db, ref(id));
      const next = Date.parse(tries?.nextTryAt ?? '');
      waits.push(next - last);
      c.advance(next - c.now().getTime());
      last = next;
      await rateBooking(v.db, id, { llm, now: c.now });
    }
    expect(waits).toEqual(waits.map((_, i) => KIND_RETRY_BASE_MS * 2 ** i));
    expect(llm.requests).toHaveLength(KIND_TRY_LIMIT);
  });

  it('a timeout counts as a failed call and is asked again', async () => {
    const v = await valueDb();
    const id = await v.booking();
    const c = clock();
    await rateBooking(v.db, id, { llm: kindModel('never'), kindTimeoutMs: 30, now: c.now });
    expect(await readKindTries(v.db, ref(id))).toMatchObject({ failures: 1 });
    c.advance(KIND_RETRY_BASE_MS);
    const r = await rateBooking(v.db, id, { llm: kindModel('hire'), now: c.now });
    expect(r?.rating).toMatchObject({ version: 2, kind: 'hire' });
  });

  it('with no model set up yet, no try is used up; the kind is asked once a model is there', async () => {
    const v = await valueDb();
    const id = await v.booking();
    const c = clock();
    for (let i = 0; i < 10; i++) await sweepValue(v.db, { now: c.now });
    expect(await readKindTries(v.db, ref(id))).toMatchObject({ failures: 0 });
    const llm = kindModel('partner');
    expect(await sweepValue(v.db, { llm, now: c.now })).toBe(1);
    expect(llm.requests).toHaveLength(1);
    expect((await ratingHistory(v.db, ref(id)))[0]).toMatchObject({ version: 2, kind: 'partner' });
  });

  it('an unknown the model itself answered is not asked again while the text is the same', async () => {
    const v = await valueDb();
    const id = await v.booking();
    const c = clock();
    const llm = kindModel({ kind: 'urgent_vip' });
    await sweepValue(v.db, { llm, now: c.now });
    expect((await ratingHistory(v.db, ref(id)))[0]?.kind).toBe('unknown');
    expect(await readKindTries(v.db, ref(id))).toBeNull();
    for (let i = 0; i < 5; i++) {
      c.advance(KIND_RETRY_BASE_MS * 8);
      await sweepValue(v.db, { llm, now: c.now });
    }
    expect(llm.requests).toHaveLength(1);
  });

  it('a changed request text starts the tries over', async () => {
    const v = await valueDb();
    const id = await v.booking();
    const c = clock();
    const llm = kindModel('throw');
    for (let i = 0; i < KIND_TRY_LIMIT + 2; i++) {
      await rateBooking(v.db, id, { llm, now: c.now });
      c.advance(KIND_RETRY_BASE_MS * 8);
    }
    expect(llm.requests).toHaveLength(KIND_TRY_LIMIT);
    await v.db.run('UPDATE booking_requests SET note=? WHERE id=?', ['We would like to hire you for a project.', id]);
    const r = await rateBooking(v.db, id, { llm: kindModel('hire'), now: c.now });
    expect(r?.rating.kind).toBe('hire');
    expect(await readKindTries(v.db, ref(id))).toBeNull();
  });
});
