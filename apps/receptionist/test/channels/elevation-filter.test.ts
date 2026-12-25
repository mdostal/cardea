import { type ContactRef, type ReplyEvent, Secret, type Turn, type TurnHandler } from '@cardea/conversation';
import { describe, expect, it, vi } from 'vitest';
import {
  createElevationFilter,
  ELEVATION_LINES,
  type ElevationEventData,
  isInternalCall,
  PASSPHRASE_REDACTED,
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

describe('in-call knowledge elevation (PANT-2677, D94)', () => {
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
      passphrase: Secret.of('7391'),
      onEvent: (e) => events.push(e),
    });

    expect(filter.isElevated()).toBe(false);
    expect(filter.recordsContact().assurance).toBe('claimed');

    const turn = dtmfTurn('#7391#');
    const replies = await collect(filter.handler(inner)(turn, new AbortController().signal));

    // Model never saw the passphrase turn
    expect(innerCalls).toHaveLength(0);
    expect(filter.mask(turn)).toBe('[passphrase redacted]');
    expect(filter.isElevated()).toBe(true);
    expect(filter.recordsContact()).toEqual({ contactId: CLAIMED.contactId, assurance: 'verified' });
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
      passphrase: Secret.of('cedar-bridge-42'),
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
    expect(filter.recordsContact().assurance).toBe('verified');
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
      passphrase: Secret.of('9999'),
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
    expect(filter.recordsContact().assurance).toBe('verified');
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
      passphrase: Secret.of('open-sesame'),
      internalCall: true,
      onEvent: (e) => events.push(e),
    });

    expect(filter.isElevated()).toBe(true);
    const announcement = filter.noteOutsideParty();
    expect(announcement).toBe(ELEVATION_LINES.relocked);
    expect(filter.isElevated()).toBe(false);
    expect(filter.recordsContact().assurance).toBe('carrier_attested');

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

  describe('D94 limits', () => {
    const PHRASE = 'cedar bridge 42';
    const lineOf = (events: ReplyEvent[]) =>
      events.flatMap((e) =>
        e.type === 'reply' ? e.reply.parts.flatMap((p) => (p.type === 'text' ? [p.text] : [])) : [],
      );
    function setup(extra: Partial<Parameters<typeof createElevationFilter>[0]> = {}) {
      const events: ElevationEventData[] = [];
      const seen: Turn[] = [];
      const onLockout = vi.fn();
      const inner: TurnHandler = async function* (turn) {
        seen.push(turn);
        yield {
          type: 'reply',
          reply: { sessionId: turn.sessionId, parts: [{ type: 'text', text: 'model reply', origin: 'system_notice' }] },
        };
      };
      const filter = createElevationFilter({
        contact: ATTESTED,
        settings: { passphrase: true, internal_call: false },
        passphrase: Secret.of(PHRASE),
        onEvent: (e) => events.push(e),
        onLockout,
        ...extra,
      });
      const say = (turn: Turn) => collect(filter.handler(inner)(turn, new AbortController().signal));
      return { filter, events, seen, onLockout, say };
    }

    it('finds the phrase inside a sentence, keeps it from the model, and masks it before handling', async () => {
      const { filter, seen, say } = setup();
      const turn = textTurn('Hi there, it is Cedar-Bridge 42. Can we talk about my order?');
      // The mask is synchronous and ready before the handler has seen the turn.
      expect(filter.mask(turn)).toBe(PASSPHRASE_REDACTED);
      expect(lineOf(await say(turn))).toEqual([ELEVATION_LINES.unlocked]);
      expect(seen).toEqual([]);
      expect(filter.recordsContact()).toEqual({ contactId: ATTESTED.contactId, assurance: 'verified' });
    });

    it('masks a failed spoken attempt and leaves ordinary speech alone', () => {
      const { filter } = setup();
      expect(filter.mask(textTurn('passphrase maple tree 7'))).toBe(PASSPHRASE_REDACTED);
      expect(filter.mask(dtmfTurn('1234#'))).toBe(PASSPHRASE_REDACTED);
      expect(filter.mask(textTurn('I would like to book a time next week.'))).toBeUndefined();
    });

    it('after three failures a correct fourth attempt stays locked, is masked, and never reaches the model', async () => {
      const { filter, events, seen, onLockout, say } = setup();
      for (const wrong of ['passphrase oak 1', 'passphrase oak 2']) {
        expect(lineOf(await say(textTurn(wrong)))).toEqual([ELEVATION_LINES.wrong]);
      }
      const third = await say(textTurn('passphrase oak 3'));
      expect(lineOf(third)).toEqual([ELEVATION_LINES.lockedOut]);
      expect(third.at(-1)).toEqual({ type: 'end', sessionId: 's1', reason: 'passphrase_lockout' });
      expect(onLockout).toHaveBeenCalledTimes(1);

      const fourth = textTurn(`passphrase ${PHRASE}`);
      expect(filter.mask(fourth)).toBe(PASSPHRASE_REDACTED);
      const replies = await say(fourth);
      expect(lineOf(replies)).toEqual([ELEVATION_LINES.lockedOut]);
      expect(replies.at(-1)).toMatchObject({ type: 'end', reason: 'passphrase_lockout' });
      expect(filter.isElevated()).toBe(false);
      expect(filter.recordsContact()).toBe(ATTESTED);
      expect(seen).toEqual([]);
      expect(events.filter((e) => e.state === 'elevated')).toEqual([]);
      expect(onLockout).toHaveBeenCalledTimes(1);
    });

    it('never resets the attempt count on success', async () => {
      const { events, say } = setup();
      await say(textTurn('passphrase oak 1'));
      await say(textTurn('passphrase oak 2'));
      await say(textTurn(`passphrase ${PHRASE}`));
      const third = await say(textTurn('passphrase oak 3'));
      expect(third.at(-1)).toMatchObject({ type: 'end', reason: 'passphrase_lockout' });
      expect(events.at(-1)).toEqual({ state: 'locked_out', method: 'passphrase', attempts: 3, maxAttempts: 3 });
    });

    it('re-locks after success when anyone else joins, and refuses the phrase for the rest of the call', async () => {
      const { filter, events, seen, say } = setup();
      await say(dtmfTurn('#4242#'));
      expect(filter.isElevated()).toBe(false);
      await say(textTurn(`passphrase ${PHRASE}`));
      expect(filter.isElevated()).toBe(true);

      expect(filter.noteOutsideParty()).toBe(ELEVATION_LINES.relocked);
      expect(filter.isElevated()).toBe(false);
      expect(filter.recordsContact()).toBe(ATTESTED);
      // A second join while locked says nothing more.
      expect(filter.noteOutsideParty()).toBeUndefined();

      const again = textTurn(`My code is ${PHRASE}`);
      expect(filter.mask(again)).toBe(PASSPHRASE_REDACTED);
      expect(lineOf(await say(again))).toEqual([ELEVATION_LINES.relocked, ELEVATION_LINES.refusedOutsideParty]);
      expect(seen).toEqual([]);
      expect(filter.isElevated()).toBe(false);
      expect(events.map((e) => e.state)).toEqual(['failed', 'elevated', 'relocked', 'refused']);
    });

    it('offers no unlock in a shared room such as a meeting', async () => {
      const { filter, events, say } = setup({ sharedRoom: true });
      expect(lineOf(await say(textTurn(`passphrase ${PHRASE}`)))).toEqual([ELEVATION_LINES.refusedOutsideParty]);
      expect(filter.isElevated()).toBe(false);
      expect(events).toEqual([{ state: 'refused', method: 'outside_party' }]);
    });

    it('treats the phrase as ordinary speech while the passphrase setting is off', async () => {
      const { filter, seen, say } = setup({ settings: { passphrase: false, internal_call: false } });
      const turn = textTurn(`It is ${PHRASE}`);
      expect(filter.mask(turn)).toBeUndefined();
      await say(turn);
      expect(seen).toEqual([turn]);
      expect(filter.isElevated()).toBe(false);
    });

    it('fixed lines never carry the phrase', () => {
      for (const line of Object.values(ELEVATION_LINES)) expect(line.toLowerCase()).not.toContain('cedar');
    });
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

  it('holds back an early model call on the passphrase or any start of it of three characters or more (PANT-3435)', () => {
    const filter = createElevationFilter({
      contact: CLAIMED,
      settings: { passphrase: true, internal_call: false },
      passphrase: Secret.of('cedar-bridge-42'),
    });
    expect(filter.mayAnticipate(textTurn('I would like to book a time'))).toBe(true);
    // "My code is ..." is an attempt whatever follows, so it is held back as the whole turn would be.
    expect(filter.mayAnticipate(textTurn('my code is 1'))).toBe(false);
    // Otherwise the words so far are held back once they end in three or more characters of the phrase.
    expect(filter.mayAnticipate(textTurn('it is ce'))).toBe(true);
    expect(filter.mayAnticipate(textTurn('it is ced'))).toBe(false);
    expect(filter.mayAnticipate(textTurn('it is Cedar, bridge'))).toBe(false);
    expect(filter.mayAnticipate(textTurn('it is cedar bridge 42'))).toBe(false);
    expect(filter.mayAnticipate(textTurn('cedar bridge 42 thanks'))).toBe(false);
    expect(filter.mayAnticipate(dtmfTurn('12'))).toBe(false);
    const off = createElevationFilter({ contact: CLAIMED, settings: { passphrase: false, internal_call: false } });
    expect(off.mayAnticipate(textTurn('it is cedar'))).toBe(true);
  });
});
