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
import type { ReplyEvent, Turn } from '@cardea/conversation';
import type { CallOutcome, ConversationHost, EndHow, LiveConversation } from '../contracts/index.js';
import type { TakeoverService } from './service.js';

export function withTakeover(host: ConversationHost, service: TakeoverService): ConversationHost {
  return {
    async begin(init) {
      return steered(await host.begin(init), init.mode ?? 'screen', service);
    },
  };
}

function steered(inner: LiveConversation, mode: 'screen' | 'message_only', service: TakeoverService): LiveConversation {
  const { sessionId } = inner;
  const stopped = new AbortController();
  const signal = AbortSignal.any([inner.signal, stopped.signal]);
  let turns = 0;
  let endAs: EndHow | undefined;
  let finished: Promise<CallOutcome> | undefined;
  /** The turn the model is answering: how to cut it off, and when it is done. */
  let answering: { abort(): void; done: Promise<void> } | undefined;

  async function* handler(turn: Turn, turnSignal: AbortSignal): AsyncGenerator<ReplyEvent> {
    if (signal.aborted) return;
    turns += 1;
    if (service.holds(sessionId)) {
      inner.noteExchange?.({ party: turn });
      return;
    }
    const cut = new AbortController();
    let settle: () => void = () => {};
    const done = new Promise<void>((resolve) => {
      settle = resolve;
    });
    const mine = { abort: () => cut.abort(), done };
    answering = mine;
    let answered = false;
    try {
      for await (const event of inner.handler(turn, AbortSignal.any([turnSignal, cut.signal, stopped.signal]))) {
        answered = true;
        yield event;
      }
      // Cut off before it was answered: the engine counted the turn and kept nothing of it.
      if (cut.signal.aborted && !answered) inner.noteExchange?.({ party: turn, counted: true });
    } finally {
      if (answering === mine) answering = undefined;
      settle();
    }
  }

  const unregister = service.register({
    sessionId,
    mode,
    over: () => signal.aborted || finished !== undefined || inner.outcome() !== undefined,
    turns: () => turns,
    async abortReply() {
      const current = answering;
      current?.abort();
      await current?.done;
    },
    noteSaid: (text) => void inner.noteExchange?.({ said: text }),
    endAs(how) {
      endAs ??= how;
    },
    stop: () => stopped.abort(),
    hold: (held) => inner.hold?.(held),
    endsAt: () => inner.endsAt?.(),
  });
  // A conversation the engine ended takes no further action, whenever the channel gets to finish it.
  signal.addEventListener('abort', unregister, { once: true });

  return {
    ...inner,
    handler,
    signal,
    finish(how) {
      finished ??= (async () => {
        unregister();
        return inner.finish(endAs ?? how);
      })();
      return finished;
    },
    discard(how) {
      unregister();
      inner.discard?.(how);
    },
  };
}
