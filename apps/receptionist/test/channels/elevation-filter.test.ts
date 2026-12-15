import { type ContactRef, type ReplyEvent, Secret, type Turn, type TurnHandler } from '@cardea/conversation';
import { describe, expect, it, vi } from 'vitest';
import {
  createElevationFilter,
  ELEVATION_LINES,
  type ElevationEventData,
  isInternalCall,
} from '../../src/channels/elevation-filter.js';
import { createEventBus } from '../../src/events/bus.js';
import { createLiveJournal } from '../../src/events/journal.js';
import { createLiveCalls } from '../../src/events/live-calls.js';
import { dataSchemaFindings, EVENT_SCHEMAS } from '../../src/events/types.js';
import { protectedBlockOf } from '../../src/settings/protected.js';
import { elevationOf } from '../../src/settings/schema.js';

const CLAIMED: ContactRef = Object.freeze({ contactId: 'contact-1', assurance: 'claimed' });
const ATTESTED: ContactRef = Object.freeze({ contactId: 'contact-2', assurance: 'carrier_attested' });

function textTurn(text: string, sessionId = 's1', contact: ContactRef = CLAIMED): Turn {
  return {
    sessionId,
    contact,
    modality: 'text',
    parts: [{ type: 'text', text, origin: 'party' }],
  };
}

function dtmfTurn(digits: string, sessionId = 's1', contact: ContactRef = CLAIMED): Turn {
  return {
    sessionId,
    contact,
    modality: 'dtmf',
    parts: [{ type: 'dtmf', digits, origin: 'party' }],
  };
}

async function collect(gen: AsyncIterable<ReplyEvent>): Promise<ReplyEvent[]> {
  const out: ReplyEvent[] = [];
  for await (const ev of gen) out.push(ev);
  return out;
}

describe('in-call knowledge elevation (PANT-2677)', () => {
  it('defaults both elevation settings to off (D56) and marks both D41 protected', () => {
    expect(elevationOf({})).toEqual({ passphrase: false, internal_call: false });
    expect(protectedBlockOf('knowledge.elevation.passphrase')).toBe('knowledge');
    expect(protectedBlockOf('knowledge.elevation.internal_call')).toBe('knowledge');
  });

  it('elevation.state event schema contains no free-text fields', () => {
    expect(dataSchemaFindings(EVENT_SCHEMAS['elevation.state'].data)).toEqual([]);
  });

  it('unlocks via DTMF passphrase outside the model, masks the turn, and scopes verified to this session only', async () => {
    const events: ElevationEventData[] = [];
    const innerCalls: Turn[] = [];
    const inner: TurnHandler = async function* (turn) {
      innerCalls.push(turn);
      yield {
        type: 'reply',
        reply: { sessionId: turn.sessionId, parts: [{ type: 'text', text: 'model reply', origin: 'system_notice' }] },
      };
    };

    const filter = createElevationFilter({
      contact: CLAIMED,
      settings: { passphrase: true, internal_call: false },
      loadPassphrase: async () => Secret.of('7391'),
      onEvent: (e) => events.push(e),
    });

    expect(filter.isElevated()).toBe(false);
    expect(filter.currentContact().assurance).toBe('claimed');

    const turn = dtmfTurn('#7391#');
    const replies = await collect(filter.handler(inner)(turn, new AbortController().signal));

    // Model never saw the passphrase turn
    expect(innerCalls).toHaveLength(0);
    expect(filter.mask(turn)).toBe('[passphrase redacted]');
    expect(filter.isElevated()).toBe(true);
    expect(filter.currentContact()).toEqual({ contactId: CLAIMED.contactId, assurance: 'verified' });
    // Original contact ref is never mutated
    expect(CLAIMED.assurance).toBe('claimed');
    expect(events).toEqual([{ state: 'elevated', method: 'passphrase' }]);
    expect(replies).toHaveLength(1);
    expect(
      replies[0]?.type === 'reply' && replies[0].reply.parts[0]?.type === 'text' ? replies[0].reply.parts[0].text : '',
    ).toBe(ELEVATION_LINES.unlocked);
  });

  it('unlocks via spoken passphrase outside the model and passes ordinary speech through', async () => {
    const events: ElevationEventData[] = [];
    const innerCalls: Turn[] = [];
    const inner: TurnHandler = async function* (turn) {
      innerCalls.push(turn);
      yield {
        type: 'reply',
        reply: { sessionId: turn.sessionId, parts: [{ type: 'text', text: 'ok', origin: 'system_notice' }] },
      };
    };

    const filter = createElevationFilter({
      contact: ATTESTED,
      settings: { passphrase: true, internal_call: false },
      loadPassphrase: async () => Secret.of('cedar-bridge-42'),
      onEvent: (e) => events.push(e),
    });

    // Ordinary speech passes through to the model and is not counted as a failed attempt
    await collect(filter.handler(inner)(textTurn('Hello, can you help me?'), new AbortController().signal));
    expect(innerCalls).toHaveLength(1);
    expect(events).toEqual([]);

    // Spoken passphrase is intercepted before the model
    const secretTurn = textTurn('passphrase cedar-bridge-42');
    await collect(filter.handler(inner)(secretTurn, new AbortController().signal));
    expect(innerCalls).toHaveLength(1);
    expect(filter.mask(secretTurn)).toBe('[passphrase redacted]');
    expect(filter.isElevated()).toBe(true);
    expect(filter.currentContact().assurance).toBe('verified');
    expect(events).toEqual([{ state: 'elevated', method: 'passphrase' }]);
  });

  it('limits wrong passphrase attempts to 3, emits security events, and ends the call on lockout', async () => {
    const events: ElevationEventData[] = [];
    const onLockout = vi.fn();
    const innerCalls: Turn[] = [];
    const inner: TurnHandler = async function* (turn) {
      innerCalls.push(turn);
      yield {
        type: 'reply',
        reply: { sessionId: turn.sessionId, parts: [{ type: 'text', text: 'unexpected', origin: 'system_notice' }] },
      };
    };

    const filter = createElevationFilter({
      contact: CLAIMED,
      settings: { passphrase: true, internal_call: false },
      loadPassphrase: async () => Secret.of('9999'),
      onEvent: (e) => events.push(e),
      onLockout,
    });

    const r1 = await collect(filter.handler(inner)(dtmfTurn('1111'), new AbortController().signal));
    const r2 = await collect(filter.handler(inner)(dtmfTurn('2222'), new AbortController().signal));
    const r3 = await collect(filter.handler(inner)(textTurn('passphrase wrong-3'), new AbortController().signal));

    expect(r1.some((e) => e.type === 'end')).toBe(false);
    expect(r2.some((e) => e.type === 'end')).toBe(false);
    expect(r3.some((e) => e.type === 'end' && e.reason === 'passphrase_lockout')).toBe(true);
    expect(onLockout).toHaveBeenCalledTimes(1);
    expect(filter.isElevated()).toBe(false);
    expect(events).toEqual([
      { state: 'failed', method: 'passphrase', attempts: 1, maxAttempts: 3 },
      { state: 'failed', method: 'passphrase', attempts: 2, maxAttempts: 3 },
      { state: 'failed', method: 'passphrase', attempts: 3, maxAttempts: 3 },
      { state: 'locked_out', method: 'passphrase', attempts: 3, maxAttempts: 3 },
    ]);
  });

  it('elevates an internal call when every party is verified and internal_call is enabled', () => {
    expect(isInternalCall([{ verified: true }, { verified: true }])).toBe(true);
    expect(isInternalCall([{ verified: true }, { verified: false }])).toBe(false);
    expect(isInternalCall([])).toBe(false);

    const events: ElevationEventData[] = [];
    const filter = createElevationFilter({
      contact: ATTESTED,
      settings: { passphrase: false, internal_call: true },
      internalCall: true,
      onEvent: (e) => events.push(e),
    });

    expect(filter.isElevated()).toBe(true);
    expect(filter.currentContact().assurance).toBe('verified');
    expect(events).toEqual([{ state: 'elevated', method: 'internal_call' }]);
  });

  it('re-locks when an outside party joins, announces the re-lock, and refuses subsequent elevation', async () => {
    const events: ElevationEventData[] = [];
    const inner: TurnHandler = async function* (turn) {
      yield {
        type: 'reply',
        reply: { sessionId: turn.sessionId, parts: [{ type: 'text', text: 'normal reply', origin: 'system_notice' }] },
      };
    };

    const filter = createElevationFilter({
      contact: ATTESTED,
      settings: { passphrase: true, internal_call: true },
      loadPassphrase: async () => Secret.of('open-sesame'),
      internalCall: true,
      onEvent: (e) => events.push(e),
    });

    expect(filter.isElevated()).toBe(true);
    const announcement = filter.noteOutsideParty();
    expect(announcement).toBe(ELEVATION_LINES.relocked);
    expect(filter.isElevated()).toBe(false);
    expect(filter.currentContact().assurance).toBe('carrier_attested');

    // Next turn announces the re-lock before the normal reply
    const replies = await collect(
      filter.handler(inner)(textTurn('What is on the roadmap?'), new AbortController().signal),
    );
    expect(replies).toHaveLength(2);
    expect(
      replies[0]?.type === 'reply' && replies[0].reply.parts[0]?.type === 'text' ? replies[0].reply.parts[0].text : '',
    ).toBe(ELEVATION_LINES.relocked);

    // Passphrase attempt while outside party is present is refused
    await collect(filter.handler(inner)(textTurn('passphrase open-sesame'), new AbortController().signal));
    expect(filter.isElevated()).toBe(false);
    expect(events).toEqual([
      { state: 'elevated', method: 'internal_call' },
      { state: 'relocked', method: 'outside_party' },
      { state: 'refused', method: 'outside_party' },
    ]);
  });

  it('tracks elevated state on LiveCalls from elevation.state events', () => {
    const clock = { now: () => Date.parse('2026-12-15T20:00:00.000Z') };
    const bus = createEventBus({ clock });
    const journal = createLiveJournal(bus, { clock, maxEventsPerSession: 100, graceMs: 60_000 });
    const liveCalls = createLiveCalls({ bus, journal });

    const ref = { scopeId: 'desk', sessionId: 's-elev', channel: { id: 'phone', kind: 'live' as const } };
    bus.publish({
      ...ref,
      type: 'session.started',
      data: { contactId: 'c1', assurance: 'carrier_attested', mode: 'screen', controls: [] },
    });
    expect(liveCalls.access('desk').list()[0]?.elevated).toBe(false);

    bus.publish({
      ...ref,
      type: 'elevation.state',
      data: { state: 'elevated', method: 'passphrase' },
    });
    expect(liveCalls.access('desk').list()[0]?.elevated).toBe(true);

    bus.publish({
      ...ref,
      type: 'elevation.state',
      data: { state: 'relocked', method: 'outside_party' },
    });
    expect(liveCalls.access('desk').list()[0]?.elevated).toBe(false);

    liveCalls.close();
    journal.close();
  });
});
