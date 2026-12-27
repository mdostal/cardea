// A live handover (s12-push, D92 point 6): a caller on a live conversation asks for the operator, and
// the operator has a paired device that takes pushes. Push is never the only route for the caller:
//
// 1. the receptionist tells the caller it is fetching the operator (`fetching`), and the device gets an
//    urgent `{kind: 'handover', id: <session>}` push;
// 2. a device that takes the conversation (`take`) within `handover.wait_seconds` has the caller;
// 3. otherwise, or when that operator lets go of it, the receptionist takes a message, as on a failed
//    forward (`message`), and the push opens a screen that says a message was taken.
//
// `handover.ring` says where a caller is put through (PANT-3653): with `phone` none of this happens and the
// phone rings; with `app` it goes as above; with `app_then_phone` the phone rings when no device took the call
// in time. A channel that cannot ring a phone, or a target without a number, asks the device as `app` does.
//
// Without a device to ask, the forward the model decided goes ahead as before. The steps are published as
// `handover.state` so the live view and that screen know where the handover stands.
import { type ConversationEventBus, emitSafely } from '../events/bus.js';
import { forwardFailedLine } from '../phone/wiring.js';
import type { ScreeningSetup } from '../screening/index.js';
import type { HandoverRing } from '../settings/schema.js';
import type { TakeoverTimers } from './service.js';

export type HandoverState = 'waiting' | 'taken' | 'phone' | 'message_taken' | 'ended';

export interface LiveHandover {
  /** Where a caller for this target is put through now: `app` when the target has no number to ring. */
  ring(targetId: string): Promise<HandoverRing>;
  /** Whether a device can be asked now: `push.handover` on and a subscribed session reaches the receptionist. */
  applies(): Promise<boolean>;
  /** Sends the urgent handover push for the session; never awaited by the conversation. */
  notify(sessionId: string): void;
  /** How long to wait for a device to take the conversation, in milliseconds. */
  waitMs(): Promise<number>;
  /** What the receptionist says: while it fetches the operator, as the phone rings, and when it takes a message. */
  lines(): Promise<{ fetching: string; phone: string; message: string }>;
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
  /** `handover.ring` as stored now. */
  ring(): Promise<HandoverRing>;
  /** `handover.wait_seconds` as stored now. */
  waitSeconds(): Promise<number>;
  screening(): Promise<ScreeningSetup>;
}

export function createLiveHandover(deps: LiveHandoverDeps): LiveHandover {
  return {
    async ring(targetId) {
      const [ring, setup] = await Promise.all([deps.ring(), deps.screening()]);
      return setup.forwardTargets.some((target) => target.id === targetId && target.e164 !== '') ? ring : 'app';
    },
    applies: deps.applies,
    notify: deps.notify,
    waitMs: async () => (await deps.waitSeconds()) * 1000,
    async lines() {
      const setup = await deps.screening();
      // The line of a failed forward: the caller is told the operator could not take the call.
      return {
        fetching: handoverFetchingLine(setup),
        phone: setup.closingLines.forwarded,
        message: forwardFailedLine(setup),
      };
    },
    publish(sessionId, state) {
      const ref = deps.bus.session(sessionId);
      if (ref !== undefined) emitSafely(deps.bus, { ...ref, type: 'handover.state', data: { state } });
    },
    timers: deps.timers,
  };
}
