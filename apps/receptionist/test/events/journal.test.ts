import { describe, expect, it } from 'vitest';
import { createEventBus, createLiveJournal, type NewConversationEvent } from '../../src/events/index.js';
import { markStored } from '../../src/events/sqlite-event-store.js';
import { CHANNEL, fakeClock } from '../support/record-events.js';

const started = (scopeId: string, sessionId: string): NewConversationEvent => ({
  scopeId,
  sessionId,
  channel: CHANNEL,
  type: 'session.started',
  data: { contactId: 'ct_0123456789abcdef01234567', assurance: 'claimed', mode: 'screen', controls: [] },
});
const heard = (scopeId: string, sessionId: string, turn: number): NewConversationEvent => ({
  scopeId,
  sessionId,
  channel: CHANNEL,
  type: 'turn.heard',
  data: { turn, modality: 'text' },
});
const ended = (scopeId: string, sessionId: string): NewConversationEvent => ({
  scopeId,
  sessionId,
  channel: CHANNEL,
  type: 'session.ended',
  data: { outcome: 'ended', why: 'completed', endedBy: 'engine', durationMs: 1000, turns: 5 },
});

describe('live journal', () => {
  it('remembers a recording stop after its event is evicted or already read', () => {
    const clock = fakeClock();
    const bus = createEventBus({ clock });
    const journal = createLiveJournal(bus, { maxEventsPerSession: 3, graceMs: 60_000, clock });
    bus.publish(started('rc-a', 's-1')); // 1
    bus.publish({
      scopeId: 'rc-a',
      sessionId: 's-1',
      channel: CHANNEL,
      type: 'recording.state',
      data: { from: 'recording', to: 'stopped', reason: 'caller_request' },
    }); // 2
    for (let turn = 1; turn <= 5; turn++) bus.publish(heard('rc-a', 's-1', turn)); // 3..7

    const kept = journal.drain('s-1');
    expect(kept?.events.map((e) => e.seq)).toEqual([5, 6, 7]);
    expect(kept?.stoppedBefore).toBe(true);
    // So no turn after the stop is marked as kept, though the stop itself is gone from the journal.
    expect(markStored(kept?.events ?? [], kept?.stoppedBefore).map((e) => e.stored)).toEqual([false, false, false]);
    expect(journal.stoppedAt('s-1', 1)).toBe(false);
    expect(journal.stoppedAt('s-1', 2)).toBe(false);
    expect(journal.stoppedAt('s-1', 3)).toBe(true);
  });

  it('bounded, resumable, dropped after grace', () => {
    const clock = fakeClock();
    const bus = createEventBus({ clock });
    const journal = createLiveJournal(bus, { maxEventsPerSession: 5, graceMs: 60_000, clock });

    bus.publish(started('rc-a', 's-1'));
    for (let turn = 1; turn <= 5; turn++) bus.publish(heard('rc-a', 's-1', turn));
    expect(journal.liveSessions('rc-a').map((s) => s.sessionId)).toEqual(['s-1']);
    bus.publish(ended('rc-a', 's-1'));
    expect(journal.liveSessions('rc-a')).toEqual([]);

    // Seven published, five kept: seq 1 and 2 were evicted, oldest first.
    const all = journal.since('rc-a', 's-1', 0);
    expect(all?.events.map((e) => e.seq)).toEqual([3, 4, 5, 6, 7]);
    expect(all?.gap).toEqual({ afterSeq: 0, throughSeq: 2, evicted: 2 });

    const resumed = journal.since('rc-a', 's-1', 5);
    expect(resumed?.events.map((e) => e.seq)).toEqual([6, 7]);
    expect(resumed?.gap).toBeUndefined();

    expect(journal.drain('s-1')?.events).toHaveLength(5);
    // Another receptionist cannot read this session.
    expect(journal.since('rc-b', 's-1', 0)).toBeUndefined();

    clock.advance(59_999);
    expect(journal.since('rc-a', 's-1', 0)).toBeDefined();
    clock.advance(1);
    expect(journal.since('rc-a', 's-1', 0)).toBeUndefined();
    expect(journal.drain('s-1')).toBeUndefined();
  });

  it('keeps receptionists apart and stops on close', () => {
    const clock = fakeClock();
    const bus = createEventBus({ clock });
    const journal = createLiveJournal(bus, { maxEventsPerSession: 500, graceMs: 60_000, clock });
    bus.publish(started('rc-a', 's-1'));
    bus.publish(started('rc-b', 's-2'));
    expect(journal.liveSessions('rc-a').map((s) => s.sessionId)).toEqual(['s-1']);
    expect(journal.liveSessions('rc-b').map((s) => s.sessionId)).toEqual(['s-2']);
    journal.close();
    bus.publish(heard('rc-a', 's-1', 1));
    expect(journal.since('rc-a', 's-1', 0)?.events).toHaveLength(1);
  });
});
