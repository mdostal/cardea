// `withTakeover(host, service)` (ui-takeover-ops): lets an operator steer every conversation a host
// begins. It wraps the engine's conversation directly, inside the recording and the event
// decorators, so what the caller says while an operator answers is still published as heard, still
// in the transcript and still read for a request to stop recording.
//
// While the model answers, a turn goes to the engine under a signal that `take` can abort; a reply
// that had not left by then never does. While an operator answers, the engine is told about each
// turn (`noteExchange`) and no model is called. The engine is told the call is held (`hold`), so the
// turn counts for the duration and DTMF limits but not the turn limits, silence is not counted, and
// the turn joins the history as the caller's words (PANT-3303). The lines are kept as they happen,
// not at the release, so the summary of a call that ends during a takeover has them too. The rules are never touched.
//
// With a `handover` (s12-push), a screening whose model decides a forward while a paired device can be
// asked is handed over live instead (live-handover.ts): the forward line and the engine's end are held
// back, the caller hears the fetching line, and the conversation stays open for `take` until the wait
// runs out or the operator lets go. Then the receptionist says the take-message line and a message-only
// conversation on the same session takes the message; the call ends as a forward that reached nobody,
// with that message, as on a failed forward.
//
// Where the caller goes is `handover.ring` (PANT-3653): `phone` leaves the forward as the model decided it, and
// with `app_then_phone` a wait nobody answered ends the conversation with that forward, so the phone rings.
import type { ConversationOutcome, ReplyEvent, Turn } from '@cardea/conversation';
import type { CallOutcome, ConversationHost, EndHow, LiveConversation } from '../contracts/index.js';
import type { HandoverState, LiveHandover } from './live-handover.js';
import type { TakeoverService } from './service.js';

export function withTakeover(
  host: ConversationHost,
  service: TakeoverService,
  handover?: LiveHandover,
): ConversationHost {
  return {
    async begin(init) {
      const mode = init.mode ?? 'screen';
      const handoff =
        handover !== undefined && mode === 'screen' && service.speaks
          ? { handover, fallback: () => host.begin({ ...init, mode: 'message_only' }) }
          : undefined;
      return steered(await host.begin(init), mode, service, handoff);
    },
  };
}

interface Handoff {
  handover: LiveHandover;
  /** Begins the message-only conversation on the same session. */
  fallback(): Promise<LiveConversation>;
}

/** Where a handover stands: not begun, waiting for a device, taken by one, ringing the phone, or taking a message. */
type Phase = 'model' | 'fetching' | 'taken' | 'phone' | 'message';

function steered(
  inner: LiveConversation,
  mode: 'screen' | 'message_only',
  service: TakeoverService,
  handoff?: Handoff,
): LiveConversation {
  const { sessionId } = inner;
  const stopped = new AbortController();
  const ended = new AbortController();
  const signal = ended.signal;
  const end = (): void => ended.abort();
  stopped.signal.addEventListener('abort', end, { once: true });
  // The engine aborts its signal once it decided; a handover keeps the conversation open past that.
  if (inner.signal.aborted) end();
  else inner.signal.addEventListener('abort', () => phase === 'model' && end(), { once: true });
  let phase: Phase = 'model';
  /** The message-only conversation a handover fell back to. */
  let message: LiveConversation | undefined;
  let waiting: unknown;
  let published: HandoverState | undefined;
  let lines: { fetching: string; phone: string; message: string } | undefined;
  /** Whether the phone rings when no device took the call in time. */
  let phoneNext = false;
  /** Whether a decided forward was already offered to the handover. */
  let offered = false;
  const current = (): LiveConversation => message ?? inner;
  let turns = 0;
  let endAs: EndHow | undefined;
  let finished: Promise<CallOutcome> | undefined;
  /** A device took it at some point: the caller had the operator, whatever came after. */
  let heldByDevice = false;
  let endedAs: EndHow | undefined;
  /** The turn the model is answering: how to cut it off, and when it is done. */
  let answering: { abort(): void; done: Promise<void> } | undefined;

  async function* handler(turn: Turn, turnSignal: AbortSignal): AsyncGenerator<ReplyEvent> {
    if (signal.aborted) return;
    turns += 1;
    if (service.holds(sessionId) || phase === 'fetching' || phase === 'taken') {
      current().noteExchange?.({ party: turn });
      return;
    }
    const conversation = current();
    const cut = new AbortController();
    let settle: () => void = () => {};
    const done = new Promise<void>((resolve) => {
      settle = resolve;
    });
    const mine = { abort: () => cut.abort(), done };
    answering = mine;
    let answered = false;
    let fetching: string | undefined;
    try {
      for await (const event of conversation.handler(turn, AbortSignal.any([turnSignal, cut.signal, stopped.signal]))) {
        answered = true;
        if (conversation === inner && phase === 'model') fetching = await handOver();
        // Handed over: the forward line and the engine's end never leave.
        if (conversation === inner && phase !== 'model') continue;
        yield event;
      }
      // Cut off before it was answered: the engine counted the turn and kept nothing of it.
      if (cut.signal.aborted && !answered) conversation.noteExchange?.({ party: turn, counted: true });
      if (fetching !== undefined) {
        yield {
          type: 'reply',
          reply: { sessionId, parts: [{ type: 'text', text: fetching, origin: 'system_notice' }] },
        };
      }
    } finally {
      if (answering === mine) answering = undefined;
      settle();
    }
  }

  const publish = (state: HandoverState): void => {
    if (handoff === undefined || published === 'message_taken' || published === 'ended') return;
    published = state;
    handoff.handover.publish(sessionId, state);
  };

  const disarm = (): void => {
    if (waiting !== undefined) handoff?.handover.timers.clearTimeout(waiting);
    waiting = undefined;
  };

  /**
   * Called on each event of a model turn until the engine decided: a forward the handover applies to
   * starts it. Resolves with the fetching line once it has begun.
   */
  const handOver = async (): Promise<string | undefined> => {
    const decided = inner.outcome()?.action;
    if (handoff === undefined || offered || decided?.type !== 'forward') return undefined;
    offered = true;
    const { handover } = handoff;
    try {
      const ring = service.dials ? await handover.ring(decided.targetId) : 'app';
      if (ring === 'phone' || !(await handover.applies())) return undefined;
      phoneNext = ring === 'app_then_phone';
      const [said, waitMs] = await Promise.all([handover.lines(), handover.waitMs()]);
      lines = said;
      phase = 'fetching';
      waiting = handover.timers.setTimeout(() => {
        waiting = undefined;
        void fallBack();
      }, waitMs);
      publish('waiting');
      handover.notify(sessionId);
      return said.fetching;
    } catch {
      // Nothing to ask with: the forward goes ahead as the model decided.
      return undefined;
    }
  };

  /** Nobody took the conversation in time, or the operator let go of it: the phone rings, or a message is taken. */
  const fallBack = async (): Promise<void> => {
    if (handoff === undefined || (phase !== 'fetching' && phase !== 'taken') || finished !== undefined) return;
    if (signal.aborted) return;
    if (phase === 'fetching' && phoneNext) {
      // The forward the model decided goes ahead now, with the line that says so.
      phase = 'phone';
      disarm();
      publish('phone');
      if (lines !== undefined) service.noted(sessionId, lines.phone);
      end();
      return;
    }
    phase = 'message';
    disarm();
    try {
      const next = await handoff.fallback();
      message = next;
      next.signal.addEventListener(
        'abort',
        () => {
          publish(next.outcome()?.action.type === 'take_message' ? 'message_taken' : 'ended');
          end();
        },
        { once: true },
      );
      if (lines !== undefined) await service.announce(sessionId, lines.message, async () => {});
    } catch {
      // The receptionist cannot go on: the call ends as a forward nobody took.
      publish('ended');
      stopped.abort();
    }
  };

  /** How a handed-over call ends: a forward that reached nobody, with the message taken after it, if any was. */
  const handedEnd = (how: EndHow): EndHow | undefined => {
    const forward = inner.outcome()?.action;
    if (forward?.type !== 'forward' || (phase !== 'message' && phase !== 'fetching')) return undefined;
    const taken = message?.outcome()?.action;
    const left = taken?.type === 'take_message' ? taken.message : message?.messageLeft?.();
    // Nothing was left: news only when no device ever took it and nothing of ours broke.
    if (left === undefined && (heldByDevice || how.by === 'our_failure' || how.by === 'operator_ended'))
      return undefined;
    return {
      by: 'forward_result',
      result: { targetId: forward.targetId, mode: 'cold', reached: 'no' },
      ...(left === undefined ? {} : { messageAfter: left }),
    };
  };

  /** What is decided: nothing while a device is asked or holds the call, then the phone or the message. */
  const outcome = (): ConversationOutcome | undefined => {
    if (phase === 'model') return inner.outcome();
    if (phase === 'message') return message?.outcome();
    const forward = phase === 'phone' ? inner.outcome() : undefined;
    return forward === undefined || lines === undefined ? forward : { ...forward, finalLine: lines.phone };
  };

  const unregister = service.register({
    sessionId,
    mode,
    over: () => signal.aborted || finished !== undefined || outcome() !== undefined,
    turns: () => turns,
    async abortReply() {
      const current = answering;
      current?.abort();
      await current?.done;
    },
    noteSaid: (text) => void current().noteExchange?.({ said: text }),
    endAs(how) {
      endAs ??= how;
    },
    stop: () => stopped.abort(),
    hold(held) {
      current().hold?.(held);
      if (held && phase === 'fetching') {
        // A device took the conversation: the caller has the operator.
        phase = 'taken';
        heldByDevice = true;
        disarm();
        publish('taken');
      } else if (!held && phase === 'taken') void fallBack();
    },
    endsAt: () => current().endsAt?.(),
  });
  // A conversation the engine ended takes no further action, whenever the channel gets to finish it.
  signal.addEventListener('abort', unregister, { once: true });

  return {
    ...inner,
    handler,
    signal,
    tick: () => current().tick(),
    // Only while a model answers: a caller waiting for a person is not asked whether they are there.
    quietLine: () => (phase === 'model' || phase === 'message' ? current().quietLine?.() : undefined),
    outcome,
    noteInterrupted: (heardText) => current().noteInterrupted?.(heardText),
    noteActivity: () => current().noteActivity?.(),
    // Only while a model answers: a device asked or holding the call decides nothing early.
    anticipate: (turn) => {
      if (phase === 'model' || phase === 'message') current().anticipate?.(turn);
    },
    noteExchange: (line) => current().noteExchange?.(line),
    aside: async (turn, notice, signal) => (phase === 'model' ? current().aside?.(turn, notice, signal) : undefined),
    finish(how) {
      finished ??= (async () => {
        unregister();
        disarm();
        const final = endAs ?? handedEnd(how) ?? how;
        if (final !== how) endedAs = final;
        if (phase !== 'model') publish(final.by === 'forward_result' && final.messageAfter ? 'message_taken' : 'ended');
        // The message conversation is never finished itself: its message is in this one's outcome.
        message?.discard?.(how);
        return inner.finish(final);
      })();
      return finished;
    },
    endedAs: () => endedAs ?? inner.endedAs?.(),
    discard(how) {
      unregister();
      disarm();
      message?.discard?.(how);
      inner.discard?.(how);
    },
  };
}
