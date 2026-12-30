// One receptionist on a text channel, for the text runner tests (c4-channel-message-contract): the
// scripted adapter under the real runner, over the real host, engine, guard, monitor, recording and
// takeover wrapper, composed with the event decorators and the call store as
// `openReceptionistRuntime` does it, on a fake clock. The model is a scripted fake that counts its
// calls; the receptionist's call records are read through the real `calls` operations.
import { createHash } from 'node:crypto';
import { type ConversationLimits, firstNumberLimits } from '@cardea/conversation';
import { type CallFacts, UNKNOWN_CALL_FACTS } from '../../../src/calls/sqlite-store.js';
import { createConversationHost } from '../../../src/channels/host.js';
import {
  type HeldReplyDraft,
  runTextChannel,
  type TextAudience,
  type TextChannelLimits,
  type TextRunnerNote,
} from '../../../src/channels/text/index.js';
import { type ScriptedTextOptions, scriptedTextChannel } from '../../../src/channels/text/scripted.js';
import type { MessageChannelParts } from '../../../src/contracts/index.js';
import { createLiveSide } from '../../../src/core/live-side.js';
import { createEventBus } from '../../../src/events/bus.js';
import { composeEvents } from '../../../src/events/compose.js';
import { createLiveJournal, LIVE_JOURNAL_DEFAULTS } from '../../../src/events/journal.js';
import type { ConversationEvent } from '../../../src/events/types.js';
import type { HomePath } from '../../../src/home/resolve.js';
import { operations } from '../../../src/operations/index.js';
import type { OperationServices } from '../../../src/operations/types.js';
import { channelRecord } from '../../../src/outgoing/channel.js';
import { freeDay } from '../../../src/outgoing/free-day.js';
import { createGate, gateOf } from '../../../src/outgoing/gate.js';
import type { ChannelOutgoing } from '../../../src/outgoing/message.js';
import {
  type CallRecorder,
  createHostRecording,
  createOperatorRecordingStop,
  createRecordingControl,
  createRecordingSessions,
} from '../../../src/recording/index.js';
import { createSafetyFactories } from '../../../src/safety/factories.js';
import type { ScreeningSetup } from '../../../src/screening/index.js';
import { ensureContactSalt } from '../../../src/store/contact-salt.js';
import type { Slug } from '../../../src/store/slug.js';
import { withTakeover } from '../../../src/takeover/host-wrapper.js';
import { createTakeoverService, messageOutput } from '../../../src/takeover/service.js';
import { context, homeWith } from '../../calls-store/fixtures.js';
import { builtinMemoryOf } from '../../knowledge/support.js';
import { baseConfig } from '../../screening/fixtures.js';
import { addReceptionist } from '../../store/fixtures.js';
import { fakeTime, settled, watchedModel } from '../../support/takeover-rig.js';

export const TEXT_CHANNEL_ID = 'channel.text-scripted';
export const TEXT_SALT = 'salt-text-fixture-0001';

type Answer = Parameters<typeof watchedModel>[0];

export interface TextRigOptions {
  answer?: Answer;
  config?: ScreeningSetup;
  secrets?: readonly string[];
  limits?: Partial<TextChannelLimits>;
  conversationLimits?: ConversationLimits;
  adapter?: ScriptedTextOptions;
  /** The receptionist's recording default; `null` is the unanswered question. Default false. */
  audioDefault?: boolean | null;
  audience?: TextAudience;
  /** A real adapter's parts in place of the scripted ones, on the rig's clock and home. */
  parts?: (at: { time: ReturnType<typeof fakeTime>; home: HomePath; slug: Slug }) => MessageChannelParts;
  /** The built-in memory over the receptionist's own file; none by default. */
  memory?: boolean;
  /** Code looks for a free day before "does 2 PM work?" is answered, as in the running service. */
  freeDay?: boolean;
  /** Ids are made with the install's own salt, as the running service does; a fixed one by default. */
  ownSalt?: boolean;
  /** The channel id the sessions are on; the scripted channel's by default. */
  channelId?: string;
  /** Where a reply goes that the check stopped; nowhere by default. */
  onHoldReply?: (draft: HeldReplyDraft) => Promise<void>;
  /** Seen before the check of every message that leaves. */
  beforeGate?: (message: ChannelOutgoing) => Promise<void>;
}

export async function textRig(opts: TextRigOptions = {}) {
  const f = await homeWith(['studio']);
  const slug = f.slugs.studio as Slug;
  const store = await f.stores.get(slug);
  const time = fakeTime();
  const salt = opts.ownSalt === true ? await ensureContactSalt(store) : TEXT_SALT;
  const channelId = opts.channelId ?? TEXT_CHANNEL_ID;
  const memory = opts.memory === true ? await builtinMemoryOf(store, slug) : undefined;
  const config = opts.config ?? baseConfig();
  const limits = opts.conversationLimits ?? { ...firstNumberLimits, maxSilenceMs: 3_600_000 }; // as on a text channel
  const model = watchedModel(opts.answer ?? (() => ({ say: 'Thank you, noted.', action: null })));
  const bus = createEventBus({ clock: time.clock });
  const journal = createLiveJournal(bus, { ...LIVE_JOURNAL_DEFAULTS, clock: time.clock });
  const side = createLiveSide({ bus, journal });
  const events: ConversationEvent[] = [];
  /** Events and what the adapter was asked to do, in one order. */
  const timeline: string[] = [];
  bus.subscribeAll((event) => {
    events.push(event);
    timeline.push(event.type === 'guard.verdict' ? `guard.${event.data.verdict}` : event.type);
  });
  const notes: TextRunnerNote[] = [];
  const errors: unknown[] = [];
  const now = () => new Date(time.clock.now()).toISOString();

  // The recording as the runtime wires it, with a recorder that counts its starts.
  const recorderStarts: string[] = [];
  const recorder: CallRecorder = {
    async start(ref) {
      recorderStarts.push(ref);
      return { recordingId: 'REC0001' };
    },
    async stop() {},
  };
  const state = { audioDefault: opts.audioDefault === undefined ? false : opts.audioDefault };
  const sessions = createRecordingSessions({});
  const audit = async () => {};
  const recording = createHostRecording({
    receptionist: slug,
    policy: async () => ({ audioDefault: state.audioDefault, announce: true, perCallOverride: true }),
    channelId,
    runtimeAudioRecording: false,
    sessions,
    callerStop: createRecordingControl({ sessions, reason: 'caller_request', audit }),
    recorder,
  });

  const started = new Map<string, { startedAt: string; rulesHash: string }>();
  const rulesTexts: string[] = [];
  const facts = (sessionId: string): CallFacts => {
    const begun = started.get(sessionId);
    const kept = sessions.facts(sessionId);
    sessions.forget(sessionId);
    return {
      ...UNKNOWN_CALL_FACTS,
      startedAt: begun?.startedAt ?? now(),
      channelId,
      runtimeId: 'text',
      modelId: model.id,
      rulesHash: begun?.rulesHash ?? 'unknown',
      ...(kept === undefined
        ? { recordingState: 'off' as const }
        : { recordingState: kept.recordingState, recordingMode: kept.recordingMode, turns: kept.turns }),
    };
  };

  const audience = { now: opts.audience ?? ('guests' as TextAudience) };
  const scripted = scriptedTextChannel(opts.adapter);
  const parts = opts.parts?.({ time, home: f.home, slug }) ?? scripted.parts;
  // The takeover service reaches the thread through the running channel, built below.
  let channel: ReturnType<typeof runTextChannel> | undefined;
  const service = createTakeoverService({
    output: messageOutput({
      send: (sessionId, text) =>
        (channel as NonNullable<typeof channel>).send?.(sessionId, text) ?? Promise.reject(new Error('no send')),
    }),
    clock: time.clock,
    timers: time.timers,
    bus,
    screening: async () => config,
    secrets: () => opts.secrets ?? [],
    audit: async () => {},
    onSpoken: (sessionId, text, by) => sessions.noteTurn(sessionId, by === 'operator' ? 'operator' : 'assistant', text),
  });
  const safety = createSafetyFactories({
    limits,
    clock: time.clock,
    secrets: () => opts.secrets ?? [],
    internalNames: () => [],
  });
  let nextId = 0;
  const { host } = composeEvents({
    bus,
    meta: {
      scopeId: slug,
      channel: { id: channelId, kind: 'message' },
      clock: time.clock,
      runtimeId: 'text',
      session: (_id, mode) => ({ controls: service.controls(mode) }),
    },
    host: ({ outcomeSink }) =>
      createConversationHost({
        recording,
        loadConfig: async () => config,
        llm: async () => model,
        ...(memory === undefined ? {} : { memory }),
        ...(opts.freeDay
          ? {
              freeDay: (contactId: string, words: string) =>
                freeDay(store, { contactId, words, salt, now: time.clock.now() }),
            }
          : {}),
        clock: time.clock,
        newId: () => `text-${++nextId}`,
        outcomeSink: outcomeSink as never,
        guardFactory(info) {
          rulesTexts.push(info.rulesText);
          started.set(info.sessionId, {
            startedAt: now(),
            rulesHash: createHash('sha256').update(info.rulesText, 'utf8').digest('hex'),
          });
          return safety.guardFactory(info);
        },
        monitorFactory: safety.monitorFactory,
        limits,
        wrapEngine: (inner) => withTakeover(inner, service),
      }),
    record: { store, journal, facts, now },
  });
  side.join(slug, { recording: createOperatorRecordingStop({ sessions, audit }) as never, takeover: service });

  const watched: MessageChannelParts = {
    ...parts,
    async deliver(to, text, permit, inReplyTo) {
      timeline.push('deliver');
      return parts.deliver(to, text, permit, inReplyTo);
    },
    ...(parts.progress === undefined
      ? {}
      : {
          async progress(to, on) {
            timeline.push(on ? 'progress.on' : 'progress.off');
            return parts.progress?.(to, on);
          },
        }),
  };
  const gate = gateOf(createGate(store, { salt, now: () => time.clock.now(), wait: async () => {} }), channelId);
  channel = runTextChannel(watched, {
    salt,
    audience: () => audience.now,
    clock: time.clock,
    timers: time.timers,
    ...(opts.limits === undefined ? {} : { limits: opts.limits }),
    events: { bus, scopeId: slug, channelId },
    record: channelRecord(store, salt, channelId),
    gate: {
      ...gate,
      async send(message, deliver) {
        await opts.beforeGate?.(message);
        return gate.send(message, deliver);
      },
    },
    ...(opts.onHoldReply === undefined ? {} : { onHoldReply: opts.onHoldReply }),
    onNote: (n) => void notes.push(n),
    onError: (e) => void errors.push(e),
  });
  const running = new AbortController();
  const run = channel.run(host, running.signal);
  await settled();

  const services = { ...f.services, ...side.services } as OperationServices;
  const ctx = context({ ...f, services });
  // biome-ignore lint/suspicious/noExplicitAny: each test reads the fields of the operation it called.
  const call = (name: string, input: Record<string, unknown>, confirmed = false): Promise<any> =>
    operations.invoke(ctx, name, input, { confirmed });
  const text = channel;

  return {
    home: f.home,
    host,
    /** Another receptionist of the same install. */
    addReceptionist: (name: string) => addReceptionist(f.home, f.registry, name),
    bus,
    slug,
    store,
    memory,
    time,
    model,
    events,
    timeline,
    notes,
    errors,
    recorderStarts,
    rulesTexts,
    recordingPolicy: state,
    audience,
    platform: scripted.platform,
    channel: text,
    service,
    run,
    running,
    /** Everything taken so far has had its turn, and every end its record. */
    async settle() {
      await text.settled();
      await settled();
      await text.settled();
    },
    /** A person posts and the runner finishes with it. */
    async post(post: Parameters<typeof scripted.platform.post>[0]) {
      const ref = await scripted.platform.post(post);
      await this.settle();
      return ref;
    },
    texts: (threadId?: string) =>
      scripted.platform.delivered.filter((d) => threadId === undefined || d.threadId === threadId).map((d) => d.text),
    ofType: <T extends ConversationEvent['type']>(type: T) =>
      events.filter((e): e is Extract<ConversationEvent, { type: T }> => e.type === type),
    /** An operation, as the operator API and the CLI reach it; `confirmed` is the operator's yes. */
    call,
    async calls() {
      return (await call('calls.list', { slug })).calls as Record<string, unknown>[];
    },
    async close() {
      running.abort();
      await run;
      await text.dispose();
    },
  };
}

export type TextRig = Awaited<ReturnType<typeof textRig>>;
