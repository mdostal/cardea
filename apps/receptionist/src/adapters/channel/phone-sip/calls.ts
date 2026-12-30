// The calls of one SIP trunk line (PANT-3025). livekit-sip takes the company's INVITE, the dispatch rule puts
// the call in its own `sip-<slug>-` room, and the LiveKit worker joins it as for any room. Its link comes
// here: the caller is who the bridge says joined, the conversation runs through the receptionist's host on
// the LiveKit runtime, and a forward the engine chose leaves the call one of two ways. `refer` hands it back
// to the company; `bridge` dials the target into the room and leaves the two of them talking.
//
// A forward nobody answers ends the call (the Plivo path takes a message instead; not yet here). The caller's
// number is what the INVITE said: untrusted, so the contact is `claimed`, under the same derivation as every
// other phone path, so a caller is the same contact on any of them.
import type { ContactRef } from '@cardea/conversation';
import { callerNumberOf } from '../../../contracts/caller-number.js';
import type {
  CallOutcome,
  ConversationHost,
  EndHow,
  ForwardResult,
  ForwardTargetResolver,
  LiveConversation,
} from '../../../contracts/index.js';
import { deriveContactId } from '../../../contracts/index.js';
import { handoffFor } from '../../voice-runtime/carrier-speech/session.js';
import type { CardeaLink } from '../../voice-runtime/livekit/link.js';
import { createLiveKitRuntime, type LiveKitRuntime } from '../../voice-runtime/livekit/runtime.js';
import type { VoiceLog, VoiceTimers } from '../../voice-runtime/livekit/session.js';
import { type SipControl, type SipProvisioned, type SipTrunkSpec, sipRoomPrefix } from './control.js';
import type { SipForwardMode } from './presets.js';

/** How long the receptionist's closing line may play before a forward goes ahead anyway. */
export const CLOSING_LINE_MAX_MS = 16_000;
/** How often a bridged call is checked for a side that hung up. */
export const BRIDGE_POLL_MS = 2_000;

/** What the running service gives the line once it can answer. */
export interface SipCallWiring {
  /** Who answers a call to this number of the trunk (PANT-3521); it throws when nobody does. */
  destination?(number: string): Promise<Pick<SipCallWiring, 'salt' | 'host' | 'targets'>>;
  host: ConversationHost;
  /** The receptionist's contact-id salt. */
  salt: string;
  targets: ForwardTargetResolver;
  labelOf?(targetId: string): string | undefined;
  timers: VoiceTimers;
  log?: VoiceLog;
  onOutcome?(outcome: CallOutcome): void;
}

export interface SipLineOptions {
  trunk: SipTrunkSpec;
  forwardMode: SipForwardMode;
  maxConcurrentCalls: number;
}

export interface SipLine {
  readonly slug: string;
  readonly roomPrefix: string;
  /** Sets the trunks and the dispatch rule up on the running server and starts answering. */
  serve(control: SipControl, wiring: SipCallWiring): Promise<void>;
  /** One worker job's link for a room of this line. */
  accept(room: string, link: CardeaLink): void;
  /** Takes no new call, lets the live ones end, then removes the trunks and the rule. */
  close(): Promise<void>;
}

const quietLog: VoiceLog = { warn: () => {} };

export function createSipLine(opts: SipLineOptions): SipLine {
  const { slug } = opts.trunk;
  const roomPrefix = sipRoomPrefix(slug);
  let serving: { control: SipControl; wiring: SipCallWiring; runtime: LiveKitRuntime; ids: SipProvisioned } | undefined;
  let closing: Promise<void> | undefined;
  const jobs = new Set<Promise<void>>();
  // A room whose call is being forwarded stays when the receptionist leaves it.
  const conversations = new Map<string, LiveConversation>();
  const keepRoom = (room: string): boolean => {
    const conversation = conversations.get(room);
    return conversation !== undefined && handoffFor(conversation.outcome()).kind === 'forward';
  };

  const after = (timers: VoiceTimers, ms: number): Promise<void> =>
    new Promise((resolve) => {
      const handle = timers.setInterval(() => {
        timers.clearInterval(handle);
        resolve();
      }, ms);
    });

  /** Resolves once the worker has left: its last line has played. */
  const workerGone = (link: CardeaLink, timers: VoiceTimers): Promise<void> =>
    link.isOpen()
      ? Promise.race([new Promise<void>((resolve) => link.onClose(resolve)), after(timers, CLOSING_LINE_MAX_MS)])
      : Promise.resolve();

  /** Waits for either side of a bridged call to hang up, then ends it for the other. */
  const watchBridge = async (room: string): Promise<void> => {
    const live = serving;
    if (!live) return;
    try {
      for (;;) {
        await after(live.wiring.timers, BRIDGE_POLL_MS);
        if (closing || !(await live.control.bridged(room))) break;
      }
    } catch (error) {
      (live.wiring.log ?? quietLog).warn({ err: (error as Error).message }, 'a bridged SIP call could not be watched');
    }
    await live.control.deleteRoom(room).catch(() => {});
  };

  const forward = async (
    room: string,
    identity: string,
    targetId: string,
    targets: ForwardTargetResolver,
    called: string | undefined,
  ): Promise<ForwardResult> => {
    const live = serving;
    const target = await targets.resolve(targetId);
    if (!live || !target) return { targetId, mode: 'cold', reached: 'no' };
    const log = live.wiring.log ?? quietLog;
    try {
      if (opts.forwardMode === 'refer') {
        await live.control.refer(room, identity, target.e164);
        return { targetId, mode: 'cold', reached: 'unknown' };
      }
      const answer = await live.control.dial(room, live.ids.outboundTrunkId, target.e164, called);
      if (answer === 'answered') {
        void watchBridge(room);
        return { targetId, mode: 'cold', reached: 'yes' };
      }
    } catch (error) {
      log.warn({ err: (error as Error).message }, 'a SIP forward failed');
    }
    await live.control.deleteRoom(room).catch(() => {});
    return { targetId, mode: 'cold', reached: 'no' };
  };

  const run = async (room: string, link: CardeaLink): Promise<void> => {
    const live = serving;
    if (!live) return;
    const { control, wiring, runtime } = live;
    const caller = await control.caller(room);
    // The bridge may give the number without its plus. One it does not name is taken as the trunk's first.
    const named = caller?.called === undefined ? undefined : `+${caller.called.replace(/^\+/, '')}`;
    const called = opts.trunk.numbers.find((one) => one === named) ?? opts.trunk.numbers[0];
    let destination: Pick<SipCallWiring, 'salt' | 'host' | 'targets'> = wiring;
    try {
      if (called !== undefined) destination = (await wiring.destination?.(called)) ?? wiring;
    } catch {
      // Nobody answers this number: it was let go, or its receptionist works for the team only.
      link.close();
      await control.deleteRoom(room).catch(() => {});
      return;
    }
    const contact: ContactRef = Object.freeze({
      contactId: deriveContactId(destination.salt, 'phone', caller?.number ?? `anonymous:${room}`),
      assurance: 'claimed',
    });
    const conversation = await destination.host.begin({
      channelSessionRef: room,
      contact,
      ends: { from: callerNumberOf(caller?.number), ...(called === undefined ? {} : { to: called }) },
    });
    conversations.set(room, conversation);
    try {
      let how: EndHow;
      try {
        runtime.bindLink(conversation.sessionId, link, room);
        await runtime.attach({ sessionId: conversation.sessionId, contact, conversation, onEvent: () => {} });
      } catch (error) {
        (wiring.log ?? quietLog).warn({ err: (error as Error).message }, 'a SIP call could not be attached');
        link.close();
        await control.deleteRoom(room).catch(() => {});
        wiring.onOutcome?.(await conversation.finish({ by: 'caller_hung_up' }));
        return;
      }
      const session = runtime.session(conversation.sessionId);
      if (session === undefined) return;
      if (conversation.openingLine) session.greet(conversation.openingLine);
      const end = await session.done;
      how = end.how;
      const handoff = handoffFor(conversation.outcome());
      const targetId = handoff.kind === 'forward' ? handoff.targetId : undefined;
      if (end.by === 'engine' && targetId !== undefined && caller) {
        await workerGone(link, wiring.timers);
        how = {
          by: 'forward_result',
          result: await forward(room, caller.identity, targetId, destination.targets, called),
        };
      } else if (keepRoom(room)) {
        // A forward with no caller left to put through: nobody took it, and the operator is told.
        if (end.by === 'engine' && targetId !== undefined)
          how = { by: 'forward_result', result: { targetId, mode: 'cold', reached: 'no' } };
        await control.deleteRoom(room).catch(() => {});
      }
      wiring.onOutcome?.(await conversation.finish(how));
    } finally {
      conversations.delete(room);
    }
  };

  return {
    slug,
    roomPrefix,

    async serve(control, wiring) {
      if (serving) throw new Error(`The SIP line of ${slug} is already answering`);
      const ids = await control.provision(opts.trunk);
      const runtime = createLiveKitRuntime({
        phone: true,
        timers: wiring.timers,
        ...(wiring.labelOf ? { labelOf: wiring.labelOf } : {}),
        ...(wiring.log ? { log: wiring.log } : {}),
        rooms: { deleteRoom: async (room) => (keepRoom(room) ? undefined : control.deleteRoom(room)) },
      });
      serving = { control, wiring, runtime, ids };
    },

    accept(room, link) {
      const live = serving;
      if (!live || closing || !room.startsWith(roomPrefix)) {
        link.close();
        return;
      }
      if (jobs.size >= opts.maxConcurrentCalls) {
        // Over the line's limit: the caller is let go at once rather than left waiting in silence.
        link.close();
        void live.control.deleteRoom(room).catch(() => {});
        return;
      }
      const job = run(room, link).catch((error: unknown) => {
        (live.wiring.log ?? quietLog).warn({ err: (error as Error).message }, 'a SIP call failed');
        link.close();
      });
      jobs.add(job);
      void job.then(() => jobs.delete(job));
    },

    close() {
      closing ??= (async () => {
        const live = serving;
        if (!live) return;
        await live.runtime.dispose();
        await Promise.all(jobs);
        await live.control.release(live.ids);
        serving = undefined;
      })();
      return closing;
    },
  };
}
