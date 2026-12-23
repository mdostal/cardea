// s7-turn-times (PANT-3310): every stored transcript line keeps its offset in milliseconds from the start
// of the call, and `calls.show` returns it as `at_ms`. A call stored before the column has none.
// The browser voice path is wired as the composition root wires it, on a clock the test moves; no
// network, no model, only the fakes in the repository. Placeholder names only.
import { firstNumberLimits } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { createCallRecordsAccess } from '../../src/calls/sqlite-store.js';
import { createConversationHost } from '../../src/channels/host.js';
import { createEventBus } from '../../src/events/bus.js';
import { composeEvents } from '../../src/events/compose.js';
import { createLiveJournal, LIVE_JOURNAL_DEFAULTS } from '../../src/events/journal.js';
import { createSafetyFactories } from '../../src/safety/factories.js';
import { callWithMessage, context, facts, homeWith, invoke, seed } from '../calls-store/fixtures.js';
import { recordingHome, wireRecording } from '../recording/support.js';
import { baseConfig } from '../screening/fixtures.js';
import { recordingModel } from '../support/compromised-model.js';
import { fakeClock, partyTurn, runTurn } from '../support/record-events.js';

const say = (text: string) => ({ say: text, action: null });

describe('s7-turn-times', () => {
  it('S7.30 a call on the fake voice runtime is stored with a rising at_ms on every turn', async () => {
    const home = await recordingHome();
    await home.setAudio('false');
    const clock = fakeClock();
    const wired = wireRecording(home, 'livekit', undefined, undefined, undefined, clock);
    const bus = createEventBus({ clock });
    const journal = createLiveJournal(bus, { ...LIVE_JOURNAL_DEFAULTS, clock });
    const config = baseConfig();
    const safety = createSafetyFactories({ limits: firstNumberLimits, clock, secrets: () => [] });
    const model = recordingModel([
      say('Thank you. What is the call about?'),
      say('I see. When is a good time to call back?'),
      say('Thank you, I will pass that on.'),
    ]);
    const composed = composeEvents({
      bus,
      meta: { scopeId: home.store.receptionistId, channel: { id: 'channel.local', kind: 'live' }, clock },
      record: {
        store: home.store,
        journal,
        facts: (sessionId) => ({ ...facts({ channelId: 'channel.local' }), ...wired.sessions.facts(sessionId) }),
        now: () => new Date(clock.now()).toISOString(),
      },
      host: ({ outcomeSink }) =>
        createConversationHost({
          loadConfig: async () => config,
          llm: async () => model,
          clock,
          newId: () => 'voice-0001',
          outcomeSink: outcomeSink ?? { async record() {} },
          guardFactory: safety.guardFactory,
          monitorFactory: safety.monitorFactory,
          limits: firstNumberLimits,
          recording: wired.recording,
        }),
    });
    const conversation = await composed.host.begin({
      channelSessionRef: 'voice-session-1',
      contact: { contactId: 'ct_0123456789abcdef01234567', assurance: 'claimed' },
    });
    for (const line of ['Hello, my name is Riley Sample.', 'It is about a book design project.', 'Tomorrow morning.']) {
      clock.advance(2_500);
      await runTurn(conversation.handler, partyTurn(conversation.sessionId, line));
    }
    await conversation.finish({ by: 'caller_hung_up' });

    const stored = await createCallRecordsAccess(home.store).getCall(conversation.sessionId);
    const turns = stored?.turns ?? [];
    // The greeting, then a caller line and a reply for each of the three turns.
    expect(turns.length).toBeGreaterThanOrEqual(7);
    const times = turns.map((turn) => turn.atMs);
    for (const at of times) expect(typeof at).toBe('number');
    for (let i = 1; i < times.length; i += 1) expect(times[i]).toBeGreaterThanOrEqual(times[i - 1] as number);
    // The greeting is at the start; each caller line comes when the runtime handed it over.
    expect(times[0]).toBe(0);
    const party = turns.filter((turn) => turn.role === 'party').map((turn) => turn.atMs);
    expect(party).toEqual([2_500, 5_000, 7_500]);
    expect(new Set(party).size).toBe(party.length);
  });

  it('S7.31 a call stored before the column shows its lines with no time, and nothing fails', async () => {
    const f = await homeWith(['alpha']);
    // The fixture's turns carry no time: they are stored as a call written before `at_ms` existed.
    const call = callWithMessage(1);
    await seed(f, 'alpha', [call]);
    const store = await f.stores.get(f.slugs.alpha as never);
    expect(await store.all('select at_ms from call_turns where call_id = ?', [call.callId])).toEqual([
      { at_ms: null },
      { at_ms: null },
      { at_ms: null },
    ]);

    const shown = (await invoke(context(f), 'calls.show', { slug: 'alpha', id: call.callId })) as {
      call: { transcript: { idx: number; at_ms: number | null }[] | null };
    };
    expect(shown.call.transcript?.map((line) => [line.idx, line.at_ms])).toEqual([
      [0, null],
      [1, null],
      [2, null],
    ]);

    // A call stored with times returns them on the same operation.
    const timed = callWithMessage(2, {
      facts: facts({ turns: facts().turns.map((turn, i) => ({ ...turn, atMs: i * 1_000 })) }),
    });
    await seed(f, 'alpha', [timed]);
    const again = (await invoke(context(f), 'calls.show', { slug: 'alpha', id: timed.callId })) as {
      call: { transcript: { at_ms: number | null }[] | null };
    };
    expect(again.call.transcript?.map((line) => line.at_ms)).toEqual([0, 1_000, 2_000]);
  });
});
