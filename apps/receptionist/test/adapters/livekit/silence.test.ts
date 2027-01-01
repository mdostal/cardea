// The silence limit in the LiveKit runtime counts silence only (PANT-2408): not the time the worker
// takes to speak a reply, and not the time the caller takes to finish an answer. The worker reports
// who is speaking (`speaking` on the link); the session tells the engine before each poll. Through
// the real host and engine, so a call the host does not pass on is caught here.
import { type ContactRef, firstNumberLimits, type TurnDecision } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { createLiveKitRuntime, ROOM_DELETE_DEADLINE_MS } from '../../../src/adapters/voice-runtime/livekit/runtime.js';
import { QUIET_CHECK_MS, QUIET_END_MS, QUIET_GOODBYE, QUIET_NOBODY, STILL_THERE } from '../../../src/channels/host.js';
import { createScriptedHost } from '../../../src/channels/scripted.js';
import type { CallOutcome, RuntimeEvent } from '../../../src/contracts/index.js';
import { baseConfig } from '../../screening/fixtures.js';
import { settle } from '../../support/fake-relay.js';
import { FakeVoiceWorker, fakeRoomService } from '../../support/fake-voice-link.js';
import { fakeClock } from '../../support/scripted-conversation.js';

const LIMIT = firstNumberLimits.maxSilenceMs;
const DURATION = firstNumberLimits.maxDurationMs;
const CONTACT: ContactRef = Object.freeze({ contactId: 'contact-fixture-1', assurance: 'claimed' });

const reply = (say: string): TurnDecision => ({ say, action: null, facts: {} });

async function rig(model: TurnDecision[] = []) {
  const time = fakeClock();
  const config = baseConfig();
  const { host } = createScriptedHost(
    { name: 'livekit-silence', caller: [], model, expect: { outcome: 'message_taken' } },
    { config, write: () => {}, clock: time.clock },
  );
  const runtime = createLiveKitRuntime({ rooms: fakeRoomService(), timers: time.timers });
  const worker = new FakeVoiceWorker();
  const events: RuntimeEvent[] = [];
  const conversation = await host.begin({ channelSessionRef: 'talk-example-1', contact: CONTACT });
  runtime.bindLink(conversation.sessionId, worker.link, 'talk-example-1');
  await runtime.attach({
    sessionId: conversation.sessionId,
    contact: CONTACT,
    conversation,
    onEvent: (e) => events.push(e),
  });
  const session = runtime.session(conversation.sessionId);
  if (session === undefined) throw new Error('the LiveKit session did not attach');
  const outcome: Promise<CallOutcome> = session.done.then((end) => conversation.finish(end.how));
  /** Moves time on, letting the worker's messages arrive first and the session's answers leave after. */
  const elapse = async (ms: number): Promise<void> => {
    await settle();
    time.elapse(ms);
    await settle();
  };
  /** Stops the runtime; true when no timer is left once the room-delete deadline has passed (the poll is gone). */
  const stopped = async (): Promise<boolean> => {
    await runtime.dispose();
    await elapse(ROOM_DELETE_DEADLINE_MS);
    return time.activeTimers() === 0;
  };
  return { time, config, runtime, worker, events, session, outcome, elapse, stopped };
}

describe('the silence limit in the LiveKit runtime', () => {
  it('does not end the call during a reply longer than the limit, and counts from its end', async () => {
    const r = await rig([reply('We can look at that for you. What is it about?')]);
    r.worker.say('Can you help me with a sign?');
    await settle();
    expect(r.worker.spoken()).toEqual(['We can look at that for you. What is it about?']);

    r.worker.speaking('agent', true);
    await r.elapse(3 * LIMIT);
    expect(r.worker.isOpen()).toBe(true);

    r.worker.speaking('agent', false);
    await r.elapse(QUIET_CHECK_MS - 1000);
    expect(r.worker.spoken()).toHaveLength(1);
    await r.elapse(2000);
    expect(r.worker.spoken().at(-1)).toBe(`${STILL_THERE} What is it about?`);
    expect(r.worker.isOpen()).toBe(true);
    await r.elapse(QUIET_END_MS + 2000);
    expect(r.worker.isOpen()).toBe(false);
    // The call closes with why it ends, then hangs up.
    expect(r.worker.received.slice(-2)).toEqual([{ t: 'say', text: QUIET_GOODBYE }, { t: 'hangup' }]);
    expect((await r.outcome).kind).toBe('message_taken');
    expect(await r.stopped()).toBe(true);
  });

  it('does not end the call while the caller talks for longer than the limit, and counts from when they stop', async () => {
    const r = await rig();
    r.worker.speaking('caller', true);
    await r.elapse(3 * LIMIT);
    expect(r.worker.isOpen()).toBe(true);
    expect(r.worker.spoken()).toEqual([]); // Speaking starts no turn; the final transcript does.

    r.worker.speaking('caller', false);
    await r.elapse(LIMIT - 1000);
    expect(r.worker.isOpen()).toBe(true);
    await r.elapse(2000);
    expect(r.worker.isOpen()).toBe(false);
    expect(await r.stopped()).toBe(true);
  });

  it('keeps the call while one side is still speaking after the other stopped', async () => {
    const r = await rig();
    r.worker.speaking('agent', true);
    r.worker.speaking('caller', true);
    r.worker.speaking('agent', false);
    await r.elapse(2 * LIMIT);
    expect(r.worker.isOpen()).toBe(true);
    r.worker.speaking('caller', false);
    await r.elapse(LIMIT + 1000);
    expect(r.worker.isOpen()).toBe(false);
    expect(await r.stopped()).toBe(true);
  });

  it('still ends a call where nobody speaks', async () => {
    const r = await rig();
    await r.elapse(QUIET_CHECK_MS + 1000);
    expect(r.worker.isOpen()).toBe(true);
    await r.elapse(QUIET_END_MS + 2000);
    expect(r.worker.isOpen()).toBe(false);
    expect(r.worker.spoken()).toEqual([expect.stringContaining(STILL_THERE), QUIET_NOBODY]);
    expect(await r.stopped()).toBe(true);
  });

  it.each(['agent', 'caller'] as const)(
    'still ends a call where the %s never stops speaking, at the duration limit',
    async (who) => {
      const r = await rig();
      r.worker.speaking(who, true);
      await r.elapse(DURATION - 2000);
      expect(r.worker.isOpen()).toBe(true);
      await r.elapse(4000);
      expect(r.worker.isOpen()).toBe(false);
      expect(r.events).toEqual([
        { type: 'speech', speaker: who },
        { type: 'ended', by: 'engine' },
      ]);
      expect(await r.stopped()).toBe(true);
    },
  );

  it('ends at once when the worker dies while speaking, and nothing keeps polling', async () => {
    const r = await rig();
    r.worker.speaking('agent', true);
    await r.elapse(2 * LIMIT);
    expect(r.worker.isOpen()).toBe(true);

    // The worker process is gone: its end of the link closes without a `speaking` off.
    r.worker.hangUp();
    await settle();
    expect(r.events).toEqual([
      { type: 'speech', speaker: 'agent' },
      { type: 'ended', by: 'caller' },
    ]);
    expect((await r.session.done).reasonCode).toBe('caller_hung_up');
    await r.outcome;
    expect(await r.stopped()).toBe(true);
  });
});
