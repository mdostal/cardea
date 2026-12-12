import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import {
  type ReplyEvent,
  runTurnWithSession,
  type SessionContext,
  TERMINATE_DEADLINE_MS,
  type TerminateOptions,
  type Transport,
  type Turn,
  type TurnHandler,
  type VoiceRuntimeContract,
} from '../src/index.js';

const turn: Turn = {
  sessionId: 's1',
  contact: { contactId: 'c1', assurance: 'claimed' },
  modality: 'text',
  parts: [{ type: 'text', text: 'hello', origin: 'party' }],
};

/** A toy transport: audio stops at once on terminate; the optional line takes 200 ms to speak. */
function toyTransport() {
  const controller = new AbortController();
  const effects: string[] = [];
  const audio: Uint8Array[] = [];
  let terminating: Promise<void> | undefined;
  async function* inbound(): AsyncGenerator<Uint8Array> {
    while (!controller.signal.aborted) {
      yield new Uint8Array([1]);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }
  const transport: Transport = {
    inbound: inbound(),
    send: async (frame) => {
      if (!controller.signal.aborted) audio.push(frame);
    },
    close: async () => controller.abort(),
    signal: controller.signal,
    terminate(sessionId, reasonCode, opts) {
      if (terminating) return terminating;
      controller.abort();
      effects.push(`terminate:${sessionId}:${reasonCode}`);
      terminating = new Promise<void>((resolve) => {
        if (opts?.speak) {
          effects.push(`speak:${opts.speak}`);
          setTimeout(resolve, 200);
        } else resolve();
      });
      return terminating;
    },
  };
  return { transport, effects, audio };
}

describe('kill path (B4.32)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('terminate is idempotent and fast on a toy transport', async () => {
    type Terminate = (sessionId: string, reasonCode: string, opts?: TerminateOptions) => Promise<void>;
    expectTypeOf<Transport['terminate']>().toEqualTypeOf<Terminate>();
    expectTypeOf<VoiceRuntimeContract['terminate']>().toEqualTypeOf<Terminate>();
    expectTypeOf<TerminateOptions>().toEqualTypeOf<{ speak?: string }>();
    expect(TERMINATE_DEADLINE_MS).toBe(500);

    const { transport, effects, audio } = toyTransport();
    await transport.send(new Uint8Array([7]));
    expect(audio).toHaveLength(1);

    let done = false;
    const first = transport.terminate('s1', 'operator_kill', { speak: 'Goodbye.' }).then(() => {
      done = true;
    });
    // Audio is cut at once, before the spoken line finishes.
    expect(transport.signal.aborted).toBe(true);
    await transport.send(new Uint8Array([8]));
    expect(audio).toHaveLength(1);

    const second = transport.terminate('s1', 'operator_kill', { speak: 'Goodbye.' });
    await vi.advanceTimersByTimeAsync(TERMINATE_DEADLINE_MS);
    await Promise.all([first, second]);
    expect(done).toBe(true);
    expect(effects).toEqual(['terminate:s1:operator_kill', 'speak:Goodbye.']);

    await transport.terminate('s1', 'limit_turns');
    expect(effects).toHaveLength(2);

    const runtime: VoiceRuntimeContract = { terminate: transport.terminate };
    await runtime.terminate('s1', 'operator_kill');
    expect(effects).toHaveLength(2);
  });

  it('session signal aborts the turn', async () => {
    const seenSignals: AbortSignal[] = [];
    // A slow handler that ignores its signal: the session wrapper must still stop it.
    const handler: TurnHandler = async function* (t, signal) {
      seenSignals.push(signal);
      yield { type: 'partial', sessionId: t.sessionId, parts: [] };
      await new Promise((resolve) => setTimeout(resolve, 10_000));
      yield { type: 'reply', reply: { sessionId: t.sessionId, parts: [] } };
    };

    async function run(abort: (session: AbortController, perTurn: AbortController) => void): Promise<string[]> {
      const session = new AbortController();
      const perTurn = new AbortController();
      const ctx: SessionContext = { sessionId: 's1', signal: session.signal };
      const events: ReplyEvent[] = [];
      const running = (async () => {
        for await (const event of runTurnWithSession(handler, turn, ctx, perTurn.signal)) events.push(event);
      })();
      await vi.advanceTimersByTimeAsync(100);
      abort(session, perTurn);
      await vi.advanceTimersByTimeAsync(TERMINATE_DEADLINE_MS);
      await running;
      expect(seenSignals.at(-1)?.aborted).toBe(true);
      return events.map((event) => event.type);
    }

    expect(await run((session) => session.abort())).toEqual(['partial']);
    expect(await run((_session, perTurn) => perTurn.abort())).toEqual(['partial']);

    // An already-ended session runs nothing.
    const ended = new AbortController();
    ended.abort();
    const none: ReplyEvent[] = [];
    for await (const event of runTurnWithSession(handler, turn, { sessionId: 's1', signal: ended.signal })) {
      none.push(event);
    }
    expect(none).toEqual([]);

    // A turn from another session is refused.
    const other = runTurnWithSession(handler, { ...turn, sessionId: 's2' }, { sessionId: 's1', signal: ended.signal });
    await expect(other.next()).rejects.toThrow(/another session/);
  });
});
