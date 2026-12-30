// `channel.a2a` as the text runner drives it (channels plan 4.6): a message kind channel whose other
// party is another agent. A peer's message is one turn, its context one session, its task the answer.
// The platform answers requests and posts nothing by itself, so a line nobody asked for (the operator's
// own, or a closing line between two messages) waits until the peer asks again.

import { TEXT_LINES } from '../../../channels/text/lines.js';
import type { TextTimers } from '../../../channels/text/runner.js';
import type { AgentPeers } from '../../../contracts/agent-peers.js';
import type { InboundSink, MessageChannelParts } from '../../../contracts/index.js';
import type { PublicHttpHandler } from '../../../contracts/public-routes.js';
import { handOver } from '../../../outgoing/permit.js';
import { createEndpoint } from './endpoint.js';
import type { A2aSettings } from './settings.js';
import { PeerTasks } from './tasks.js';

/** A reply is cut into parts of this many characters; the protocol itself has no cap. */
export const A2A_MAX_TEXT = 8000;

export interface A2aChannelDeps {
  settings: A2aSettings;
  peers: AgentPeers;
  publicAddress(): Promise<string | undefined>;
  clock: { now(): number };
  timers?: TextTimers;
  onError?(error: unknown): void;
}

export interface A2aChannel {
  readonly parts: MessageChannelParts;
  /** The handlers of the two public routes, by path suffix. */
  readonly http: Readonly<Record<string, PublicHttpHandler>>;
  /** The lines kept for a conversation until its peer asks again. */
  waiting(threadId: string): readonly string[];
}

const realTimers: TextTimers = {
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export function createA2aChannel(deps: A2aChannelDeps): A2aChannel {
  const tasks = new PeerTasks(() => deps.clock.now());
  const stop = new AbortController();
  let sink: InboundSink | undefined;
  let lines = 0;

  const http = createEndpoint({
    settings: deps.settings,
    tasks,
    peers: deps.peers,
    publicAddress: deps.publicAddress,
    sink: () => sink,
    now: () => deps.clock.now(),
    timers: deps.timers ?? realTimers,
    onError: deps.onError ?? (() => {}),
  });

  return {
    http,
    waiting: (threadId) => tasks.unasked(threadId),
    parts: {
      traits: { kind: 'message', features: ['text'] },
      // The peer is who its token says, which the operator gave it. An agent has no phone to prove.
      identity: { kind: 'a2a', assurance: 'carrier_attested', selfPairing: false },
      limits: { maxTextLength: A2A_MAX_TEXT },
      async listen(onEvent, signal) {
        if (signal.aborted || stop.signal.aborted) return;
        sink = onEvent;
        const ended = AbortSignal.any([signal, stop.signal]);
        await new Promise<void>((resolve) => ended.addEventListener('abort', () => resolve(), { once: true }));
        sink = undefined;
      },
      async deliver(to, text, permit, inReplyTo) {
        await handOver(permit, { thread: to.id, text });
        tasks.line(to.id, text, inReplyTo);
        lines += 1;
        return { messageRef: `${to.id}#${lines}` };
      },
      answered: (to, messageRef, refused) => tasks.finish(to.id, messageRef, refused),
      async dispose() {
        stop.abort();
        tasks.close(TEXT_LINES.unavailable);
      },
    },
  };
}
