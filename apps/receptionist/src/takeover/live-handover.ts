// A live handover (s12-push, D92 point 6): a caller on a live conversation asks for the operator, and
// the operator has a paired device that takes pushes. Push is never the only route for the caller:
//
// 1. the receptionist tells the caller it is fetching the operator (`fetching`), and the device gets an
//    urgent `{kind: 'handover', id: <session>}` push;
// 2. a device that takes the conversation (`take`) within `handover.wait_seconds` has the caller;
// 3. otherwise, or when that operator lets go of it, the receptionist takes a message, as on a failed
//    forward (`message`), and the push opens a screen that says a message was taken.
//
// Without a device to ask, the forward the model decided goes ahead as before. The steps are published as
// `handover.state` so the live view and that screen know where the handover stands.
import { type ConversationEventBus, emitSafely } from '../events/bus.js';
import { forwardFailedLine } from '../phone/wiring.js';
import type { ScreeningSetup } from '../screening/index.js';
import type { TakeoverTimers } from './service.js';

export type HandoverState = 'waiting' | 'taken' | 'message_taken' | 'ended';

export interface LiveHandover {
  /** Whether a device can be asked now: `push.handover` on and a subscribed session reaches the receptionist. */
  applies(): Promise<boolean>;
  /** Sends the urgent handover push for the session; never awaited by the conversation. */
  notify(sessionId: string): void;
  /** How long to wait for a device to take the conversation, in milliseconds. */
  waitMs(): Promise<number>;
  /** What the receptionist says: while it fetches the operator, and when it takes a message instead. */
  lines(): Promise<{ fetching: string; message: string }>;
  /** Tells the live view where the handover stands. */
  publish(sessionId: string, state: HandoverState): void;
  timers: TakeoverTimers;
}

/** What the caller hears while the receptionist fetches the operator. */
export function handoverFetchingLine(setup: ScreeningSetup): string {
  return `Please hold on while I fetch ${setup.receptionistName}.`;
}

export interface LiveHandoverDeps {
  bus: ConversationEventBus;
  timers: TakeoverTimers;
  /** Whether a device can be asked for this receptionist now (settings and subscriptions as stored now). */
  applies(): Promise<boolean>;
  /** Sends the urgent push. */
  notify(sessionId: string): void;
  /** `handover.wait_seconds` as stored now. */
  waitSeconds(): Promise<number>;
  screening(): Promise<ScreeningSetup>;
}

export function createLiveHandover(deps: LiveHandoverDeps): LiveHandover {
  return {
    applies: deps.applies,
    notify: deps.notify,
    waitMs: async () => (await deps.waitSeconds()) * 1000,
    async lines() {
      const setup = await deps.screening();
      // The line of a failed forward: the caller is told the operator could not take the call.
      return { fetching: handoverFetchingLine(setup), message: forwardFailedLine(setup) };
    },
    publish(sessionId, state) {
      const ref = deps.bus.session(sessionId);
      if (ref !== undefined) emitSafely(deps.bus, { ...ref, type: 'handover.state', data: { state } });
    },
    timers: deps.timers,
  };
}
