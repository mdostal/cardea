// The running service's side of a hosted voice agent (s28-phone-agent): one receptionist, as the phone agent
// routes see it. The receptionist runtime is opened on the first request and kept until the adapter instance is
// replaced or the service stops. No provider is named here.
import { firstNumberLimits, type Registry } from '@cardea/conversation';
import type { CallOutcome } from '../contracts/outcome.js';
import { type ConversationEventBus, emitSafely } from '../events/bus.js';
import { lineIdOf } from '../phone/lines.js';
import type { AnnouncedCall, PhoneAgentReceptionist } from '../phone-agent/service.js';
import { readPublished } from '../phone-agent/store.js';
import { readReceptionistFile } from '../store/receptionist-store.js';
import type { HomePath, Slug } from '../store/slug.js';
import type { HomeRuntime } from './adapters.js';
import type { LiveSide } from './live-side.js';
import {
  openReceptionistRuntime,
  type ReceptionistRuntime,
  type ReceptionistRuntimeDeps,
} from './receptionist-runtime.js';

export interface PhoneAgentWiringDeps {
  readonly home: HomePath;
  readonly slug: Slug;
  readonly runtime: HomeRuntime;
  readonly registry: Registry;
  readonly settings: ReceptionistRuntimeDeps['settings'];
  readonly adapterId: string;
  readonly live?: LiveSide;
  readonly warn?: (message: string) => void;
}

export interface WiredPhoneAgentReceptionist extends PhoneAgentReceptionist {
  close(): Promise<void>;
}

function ended(outcome: CallOutcome): Record<string, unknown> {
  switch (outcome.kind) {
    case 'forwarded':
      return { outcome: 'forwarded', targetId: outcome.targetId, reached: outcome.reached };
    case 'message_taken':
      return { outcome: 'message_taken', why: outcome.why, messageId: outcome.messageId };
    default:
      return { outcome: 'ended', why: outcome.why };
  }
}

/** Says on the live stream that a phone agent call was kept: its start and its end, after both happened. */
export function announcePhoneAgentCall(
  bus: ConversationEventBus,
  slug: string,
  adapterId: string,
  call: AnnouncedCall,
) {
  const ref = { scopeId: slug, sessionId: call.callId, channel: { id: adapterId, kind: 'live' as const } };
  emitSafely(bus, {
    ...ref,
    type: 'session.started',
    data: {
      contactId: call.contact.contactId,
      assurance: 'claimed',
      mode: 'screen',
      runtimeId: adapterId,
      recording: 'transcript_only',
      controls: [],
    },
  });
  const durationMs = Math.max(0, Date.parse(call.endedAt) - Date.parse(call.startedAt)) || 0;
  emitSafely(bus, {
    ...ref,
    type: 'session.ended',
    data: { ...ended(call.outcome), endedBy: 'engine', durationMs, turns: call.turns, callId: call.callId },
  } as Parameters<typeof emitSafely>[1]);
}

export function phoneAgentReceptionist(deps: PhoneAgentWiringDeps): WiredPhoneAgentReceptionist {
  const { home, slug, adapterId } = deps;
  let opened: Promise<ReceptionistRuntime> | undefined;
  const open = (): Promise<ReceptionistRuntime> => {
    opened ??= openReceptionistRuntime({
      home,
      slug,
      runtime: deps.runtime,
      registry: deps.registry,
      settings: deps.settings,
      path: { channelId: adapterId, audience: 'guests', runtimeId: adapterId, runtimeAudioRecording: false },
      limits: firstNumberLimits,
      ...(deps.live === undefined ? {} : { live: deps.live }),
      ...(deps.warn === undefined ? {} : { warn: deps.warn }),
    }).catch((error: unknown) => {
      opened = undefined;
      throw error;
    });
    return opened;
  };
  return {
    slug,
    adapterId,
    salt: async () => (await open()).salt,
    hosted: async () => (await open()).hosted,
    lineId: (number) => lineIdOf(home, { to: number }),
    published: () => readReceptionistFile(home, slug, readPublished),
    hasCall: (callId) =>
      readReceptionistFile(
        home,
        slug,
        async (store) => (await store.get('select id from calls where id = ?', [callId])) !== undefined,
      ),
    announce(call) {
      if (deps.live === undefined) return;
      try {
        announcePhoneAgentCall(deps.live.bus, slug, adapterId, call);
      } catch {
        deps.warn?.(`${adapterId}: a kept call could not be announced on the live stream`);
      }
    },
    fault: (what) => deps.warn?.(`${adapterId}: ${what}`),
    async close() {
      const current = opened;
      opened = undefined;
      if (current === undefined) return;
      try {
        await (await current).close();
      } catch {
        // Nothing was opened.
      }
    },
  };
}
