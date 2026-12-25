// s21-autonomy-ladder (PANT-3405, D117, D41, D110): how far Cardea assigns value outcomes on its own, per
// receptionist and request kind. Invented slugs, bookings and ids only; no network.
//
//   S21.14  a raise asked for over the API or MCP is a pending approval until the terminal code is typed back
//   S21.15  given assign_and_tell, a thin rating waits and a scam hold sends nothing
//   S21.16  after ten confirmed suggestions of one kind with no change, a raise is suggested; the level stays
import { describe, expect, it } from 'vitest';
import { openBookingStore } from '../../src/booking/store.js';
import { createApiPlugin } from '../../src/control/api/plugin.js';
import { createMcpServer } from '../../src/control/mcp/server.js';
import type { HomePath } from '../../src/home/resolve.js';
import { createOperatorServer } from '../../src/http/operator.js';
import { operations } from '../../src/operations/index.js';
import { openReceptionistFile } from '../../src/store/receptionist-store.js';
import type { Store } from '../../src/store/sqlite.js';
import { autonomyLevel, RAISE_AFTER, setAutonomy } from '../../src/value/autonomy.js';
import { decideOutcomes } from '../../src/value/outcomes.js';
import { decideValueOutcome } from '../../src/value/policy-store.js';
import { saveRating } from '../../src/value/store.js';
import {
  answerSuggestion,
  assignsAtOnce,
  listSuggestions,
  type Suggestion,
  suggestFor,
} from '../../src/value/suggest.js';
import type { ValueRating } from '../../src/value/types.js';
import { bearer, captureLogger, TOKEN } from '../http/support.js';
import { slug } from '../store/fixtures.js';
import { policyHome, rated, WED } from './policy-support.js';

const clock = () => WED;
const AT = { source: 'booking' as const, eventType: 'intro-30', at: WED };

async function withStudio<T>(home: HomePath, run: (db: Store) => Promise<T>): Promise<T> {
  const file = await openReceptionistFile(home, slug('studio'));
  try {
    return await run(file.store);
  } finally {
    await file.close();
  }
}

/** A booked request starting at `start`. */
async function booked(db: Store, uid: string, start: string): Promise<string> {
  const booking = await (await openBookingStore(db)).create({
    eventTypeId: '101',
    slotStart: start,
    state: 'booked',
    providerBookingId: uid,
    attendeeName: 'Example Guest',
    attendeeEmail: 'guest@example.com',
    attendeeTimeZone: 'UTC',
    note: '',
  });
  return booking.id;
}

async function rate(db: Store, bookingId: string, score: number, extra: Partial<ValueRating> = {}): Promise<void> {
  const rating: Omit<ValueRating, 'version'> = {
    item: { kind: 'booking', channel: '', id: bookingId },
    score,
    band: score >= 70 ? 'operator' : 'assistant',
    thin: false,
    hold: null,
    kind: 'buy',
    reasons: [],
    claims: [],
    redFlags: [],
    sources: ['request'],
    ratedAt: new Date(WED).toISOString(),
    ...extra,
  };
  await saveRating(db, rating, `fp-${bookingId}`, `rq-${bookingId}`);
}

describe('S21.14 a raise asked for over the API or MCP', () => {
  it('is a pending approval until a person types the terminal code back; lowering is not', async () => {
    const p = await policyHome();
    const app = createOperatorServer({
      version: 'test',
      host: '127.0.0.1',
      port: 0,
      logger: captureLogger().log,
      api: { readToken: async () => TOKEN, listReceptionists: async () => [] },
      control: createApiPlugin(operations, { home: p.h.home, services: p.services, approvals: p.approvals }),
    });
    await app.ready();
    const mcp = createMcpServer(
      operations,
      { home: p.h.home, services: p.services, approvals: p.approvals },
      { scope: 'full' },
    );
    const raise = { slug: 'studio', kind: 'buy', level: 'assign_and_tell' };

    const pending = await app.inject({
      method: 'POST',
      url: '/api/v1/operations/value.autonomy.set',
      headers: bearer(TOKEN),
      payload: raise,
    });
    expect(pending.statusCode).toBe(202);
    const { id, summary } = (pending.json() as { data: { pending_approval: { id: string; summary: string } } }).data
      .pending_approval;
    expect(summary).toContain('an operator call is assigned to you at once too');
    const viaMcp = await mcp.callTool('value.autonomy.set', raise);
    expect(JSON.parse(viaMcp.content[0]?.text ?? '{}')).toMatchObject({ data: { pending_approval: { id } } });
    // Nothing changed: the default is in force.
    expect(await autonomyLevel(p.h.home, 'studio', 'buy')).toBe('assistant_calls');

    // A script at the CLI cannot raise it either.
    const scripted = await p.h.run(['value', 'autonomy-set', 'studio', 'buy', 'assign_and_tell', '--yes'], {
      confirm: async () => true,
      isTerminal: false,
    });
    expect(scripted.code).not.toBe(0);
    expect(await autonomyLevel(p.h.home, 'studio', 'buy')).toBe('assistant_calls');

    // The person at the terminal types the code back, and only then it applies.
    const approved = await p.approve(id);
    expect(approved.err).toBe('');
    expect(await autonomyLevel(p.h.home, 'studio', 'buy')).toBe('assign_and_tell');
    expect(await autonomyLevel(p.h.home, 'studio', 'hire')).toBe('assistant_calls');
    const [row] = await p.registry<{ level: string; approval_id: string | null }>(
      `select level, approval_id from value_autonomy where slug = 'studio' and request_kind = 'buy'`,
    );
    expect(row).toEqual({ level: 'assign_and_tell', approval_id: id });

    // Lowering works on the API with a confirmation, and makes no approval.
    const lower = await app.inject({
      method: 'POST',
      url: '/api/v1/operations/value.autonomy.set',
      headers: bearer(TOKEN),
      payload: { slug: 'studio', kind: '*', level: 'suggest' },
    });
    expect(lower.statusCode).toBe(200);
    expect(await autonomyLevel(p.h.home, 'studio', 'hire')).toBe('suggest');
    // The kind's own level still wins over `*`.
    expect(await autonomyLevel(p.h.home, 'studio', 'buy')).toBe('assign_and_tell');
    // The same raise back over MCP is pending again, now over `suggest`.
    const back = await mcp.callTool('value.autonomy.set', { slug: 'studio', kind: '*', level: 'assistant_calls' });
    expect(JSON.parse(back.content[0]?.text ?? '{}')).toMatchObject({ data: { pending_approval: {} } });
    expect(await autonomyLevel(p.h.home, 'studio', 'hire')).toBe('suggest');

    // The module refuses a raise nobody approved, whatever calls it.
    await expect(
      setAutonomy(p.h.home, { slug: 'studio', kind: 'hire', level: 'assign_and_tell', approved: false }),
    ).rejects.toThrow(/needs a person's approval/);
    await app.close();
  });
});

describe('S21.15 given assign_and_tell', () => {
  it('a thin rating waits, a scam hold sends nothing, and a clean operator call is assigned with a notice', async () => {
    const p = await policyHome();
    await setAutonomy(p.h.home, { slug: 'studio', kind: 'buy', level: 'assign_and_tell', approved: true });
    const asked: Suggestion[] = [];
    const told: Suggestion[] = [];
    const ids = await withStudio(p.h.home, async (db) => {
      const thin = await booked(db, 'ev-thin', '2099-01-06T10:00:00.000Z');
      const scam = await booked(db, 'ev-scam', '2099-01-06T11:00:00.000Z');
      const clean = await booked(db, 'ev-clean', '2099-01-06T12:00:00.000Z');
      const gone = await booked(db, 'ev-gone', '2020-01-06T12:00:00.000Z');
      await rate(db, thin, 85, { thin: true });
      await rate(db, scam, 90, { hold: 'decline_hold' });
      await rate(db, clean, 85);
      await rate(db, gone, 85);
      await decideOutcomes(p.h.home, 'studio', db, clock, {
        ask: (s) => asked.push(s),
        tell: (s) => told.push(s),
      });
      return { thin, scam, clean, gone };
    });

    // The thin rating waits for the operator, even at the top level.
    expect(asked.map((s) => [s.item.id, s.proposed, s.state, s.waits])).toEqual([
      [ids.thin, 'operator', 'pending', true],
    ]);
    // The scam hold makes no suggestion, no ask and no notice.
    const all = await listSuggestions(p.h.home, 'studio', { state: 'all' });
    expect(all.find((s) => s.item.id === ids.scam)).toBeUndefined();
    // The clean operator calls are assigned at once, and the operator is told about each (by id only).
    expect(told.map((s) => [s.item.id, s.state, s.told, s.assigned]).sort()).toEqual(
      [
        [ids.clean, 'auto', true, 'operator'],
        [ids.gone, 'auto', true, 'operator'],
      ].sort(),
    );

    // Changeable until the call starts: one in the future can be dropped, one that has started cannot.
    const clean = told.find((s) => s.item.id === ids.clean)?.id ?? '';
    const gone = told.find((s) => s.item.id === ids.gone)?.id ?? '';
    await p.ok(['value', 'drop', 'studio', clean]);
    expect((await listSuggestions(p.h.home, 'studio', { state: 'dropped' })).map((s) => s.id)).toEqual([clean]);
    const late = await p.h.run(['value', 'drop', 'studio', gone], { confirm: async () => true });
    expect(late.err).toContain('its call has started');

    // The rule itself, level by level.
    const operatorCall = { outcome: 'operator' as const, waits: false };
    const assistantCall = { outcome: 'assistant' as const, waits: false };
    expect(assignsAtOnce('assign_and_tell', operatorCall, null)).toBe(true);
    expect(assignsAtOnce('assistant_calls', operatorCall, null)).toBe(false);
    expect(assignsAtOnce('assistant_calls', assistantCall, null)).toBe(true);
    expect(assignsAtOnce('suggest', assistantCall, null)).toBe(false);
    expect(assignsAtOnce('assign_and_tell', { outcome: 'operator', waits: true }, null)).toBe(false);
    expect(assignsAtOnce('assign_and_tell', { outcome: 'decline_hold', waits: true }, null)).toBe(false);
    // An assignment a person made is never replaced silently.
    expect(
      assignsAtOnce('assign_and_tell', operatorCall, {
        suggestion: 'vs_x',
        outcome: 'assistant',
        pair: null,
        state: 'confirmed',
      }),
    ).toBe(false);
  });
});

describe('S21.16 after ten confirmed suggestions of one kind', () => {
  it('suggests a raise and leaves the level as it is; a change resets the record', async () => {
    const p = await policyHome();
    const confirmOne = async (n: number, kind: 'buy' | 'hire', answer: 'confirm' | 'drop' = 'confirm') => {
      const item = { kind: 'booking' as const, channel: '', id: `bk-${kind}-${n}` };
      const decided = await decideValueOutcome(p.h.home, 'studio', rated(85, { item, kind }), AT);
      const s = await suggestFor(p.h.home, decided.outcome, kind, clock);
      if (s.suggestion === null) throw new Error('no suggestion');
      expect(s.suggestion.state).toBe('pending');
      await answerSuggestion(p.h.home, 'studio', s.suggestion.id, { kind: answer }, clock);
    };
    const show = async () => JSON.parse(await p.ok(['value', 'autonomy', 'studio', '--json']));

    for (let n = 1; n < RAISE_AFTER; n++) await confirmOne(n, 'buy');
    expect((await show()).raises).toEqual([]);
    await confirmOne(RAISE_AFTER, 'buy');
    for (let n = 1; n <= RAISE_AFTER; n++) await confirmOne(n, 'hire', n === 3 ? 'drop' : 'confirm');

    const shown = await show();
    expect(shown.raises).toEqual([
      {
        kind: 'buy',
        from: 'assistant_calls',
        to: 'assign_and_tell',
        confirmed: RAISE_AFTER,
        next: 'cardea value autonomy-set studio buy assign_and_tell',
      },
    ]);
    // Suggested only: nothing was raised.
    expect(await autonomyLevel(p.h.home, 'studio', 'buy')).toBe('assistant_calls');
    expect(shown.kinds.find((k: { kind: string }) => k.kind === 'buy')).toEqual({
      kind: 'buy',
      level: 'assistant_calls',
      set_here: false,
    });
    expect(await p.registry('select * from value_autonomy')).toEqual([]);
  });
});
