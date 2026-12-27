// One receptionist an operator can steer, for the takeover tests (ui-takeover-ops): the real host,
// engine, gate, guard and monitor over a scripted model, with the event decorators and the takeover
// wrapper as `openReceptionistRuntime` puts them together, on a fake clock. The voice runtime is a
// fake that records what it was told to speak. The operator's side is the real operator API.
import { createHash } from 'node:crypto';
import {
  type ConversationLimits,
  firstNumberLimits,
  type HistoryMessage,
  type LlmAdapter,
  type LlmRequest,
  type LlmResponse,
  type TurnDecision,
} from '@cardea/conversation';
import { createConversationHost, type HostMode } from '../../src/channels/host.js';
import type { CallOutcome, LiveConversation, OutcomeSink, VoiceRuntimeAdapter } from '../../src/contracts/index.js';
import { createApiPlugin } from '../../src/control/api/plugin.js';
import { createLiveSide } from '../../src/core/live-side.js';
import { createEventBus } from '../../src/events/bus.js';
import { composeEvents } from '../../src/events/compose.js';
import { createLiveJournal, LIVE_JOURNAL_DEFAULTS } from '../../src/events/journal.js';
import type { ConversationEvent } from '../../src/events/types.js';
import { createOperatorServer } from '../../src/http/operator.js';
import { operations } from '../../src/operations/index.js';
import type { OperationServices } from '../../src/operations/types.js';
import { RecordingStartError } from '../../src/recording/index.js';
import { createSafetyFactories } from '../../src/safety/factories.js';
import type { ScreeningSetup } from '../../src/screening/index.js';
import type { Slug } from '../../src/store/slug.js';
import { withTakeover } from '../../src/takeover/host-wrapper.js';
import { createLiveHandover, type LiveHandoverDeps } from '../../src/takeover/live-handover.js';
import {
  callOutput,
  createTakeoverService,
  type OperatorOutput,
  type TakeoverAudit,
} from '../../src/takeover/service.js';
import type { TakeoverActor } from '../../src/takeover/types.js';
import { bearer, captureLogger, TOKEN, track } from '../http/support.js';
import { baseConfig } from '../screening/fixtures.js';
import { makeHome } from '../store/fixtures.js';
import { partyTurn, runTurn } from './record-events.js';

export const RIG_SLUG = 'studio';
export const OPERATOR: TakeoverActor = { via: 'api', tokenId: 'operator' };

/** A fake clock with one-shot timers that fire only when `elapse` moves time. */
export function fakeTime(start = Date.UTC(2026, 0, 1)) {
  let now = start;
  let nextId = 0;
  const pending = new Map<number, { at: number; fn: () => void }>();
  return {
    clock: { now: () => now },
    timers: {
      setTimeout(fn: () => void, ms: number) {
        pending.set(++nextId, { at: now + ms, fn });
        return nextId;
      },
      clearTimeout: (handle: unknown) => void pending.delete(handle as number),
    },
    elapse(ms: number) {
      const end = now + ms;
      for (;;) {
        const due = [...pending].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (due === undefined) break;
        pending.delete(due[0]);
        now = Math.max(now, due[1].at);
        due[1].fn();
      }
      now = end;
    },
    armed: () => pending.size,
  };
}

/** Lets everything that waits on a resolved promise run. */
export const settled = () => new Promise<void>((resolve) => setImmediate(resolve));

type Answer = (req: LlmRequest<TurnDecision>) => TurnDecision | Promise<TurnDecision>;

/** The model fake: answers each call with `answer` and keeps what it was given. */
export function watchedModel(answer: Answer): LlmAdapter & { readonly requests: LlmRequest<TurnDecision>[] } {
  const requests: LlmRequest<TurnDecision>[] = [];
  return {
    id: 'llm.watched',
    requests,
    async generate<T>(req: LlmRequest<T>): Promise<LlmResponse<T>> {
      const request = req as unknown as LlmRequest<TurnDecision>;
      requests.push({ ...request, history: request.history.map((m) => ({ ...m })) });
      return {
        value: (await answer(request)) as T,
        usage: { inputTokens: 1, outputTokens: 1 },
        finishReason: 'stop',
        model: 'watched',
      };
    },
  };
}

/** A voice runtime that only records: what it was told to speak, and which calls it ended. */
export function fakeVoice(operatorSpeech = true) {
  const spoken: { sessionId: string; text: string }[] = [];
  const terminated: { sessionId: string; reasonCode: string; speak?: string }[] = [];
  const runtime = {
    id: 'voice_runtime.fake',
    capability: 'voice_runtime',
    capabilities: { bargeIn: false, transcripts: 'final', media: 'carrier', languages: 'any', operatorSpeech },
    async attach() {
      throw new Error('the rig plays the caller itself');
    },
    async dispose() {},
    ...(operatorSpeech
      ? { speak: async (sessionId: string, text: string) => void spoken.push({ sessionId, text }) }
      : {}),
    async terminate(sessionId: string, reasonCode: string, opts?: { speak?: string }) {
      terminated.push({ sessionId, reasonCode, ...(opts?.speak === undefined ? {} : { speak: opts.speak }) });
    },
  } as unknown as VoiceRuntimeAdapter;
  return { runtime, spoken, terminated };
}

export interface TakeoverRigOptions {
  /** Answers the model; default: a fixed line and no action. */
  answer?: Answer;
  operatorSpeech?: boolean;
  config?: ScreeningSetup;
  secrets?: readonly string[];
  limits?: ConversationLimits;
  /** Replaces the fake voice runtime, e.g. with a text channel. */
  output?: OperatorOutput;
  /** Hands a decided forward over live to a paired device (s12-push); the rig's bus, clock and config. */
  handover?: Pick<LiveHandoverDeps, 'applies' | 'notify' | 'waitSeconds'> & Partial<Pick<LiveHandoverDeps, 'ring'>>;
}

export function takeoverRig(opts: TakeoverRigOptions = {}) {
  const home = makeHome();
  const time = fakeTime();
  const config = opts.config ?? baseConfig();
  const limits = opts.limits ?? firstNumberLimits;
  const model = watchedModel(opts.answer ?? (() => ({ say: 'How can I help?', action: null })));
  const voice = fakeVoice(opts.operatorSpeech);
  const bus = createEventBus({ clock: time.clock });
  const journal = createLiveJournal(bus, { ...LIVE_JOURNAL_DEFAULTS, clock: time.clock });
  const side = createLiveSide({ bus, journal });
  const events: ConversationEvent[] = [];
  bus.subscribeAll((event) => events.push(event));
  const audit: TakeoverAudit[] = [];
  const transcript: string[] = [];
  const outcomes: Parameters<OutcomeSink['record']>[0][] = [];
  /** Where the channel was told to put a call through: ids only. */
  const forwarded: { sessionId: string; targetId: string; speak?: string }[] = [];
  const rulesHashes: string[] = [];
  let nextId = 0;

  const output =
    opts.output ??
    callOutput(voice.runtime, () => ({
      async forwardNow(sessionId, targetId, said) {
        forwarded.push({ sessionId, targetId, ...(said?.speak === undefined ? {} : { speak: said.speak }) });
      },
    }));
  const service = createTakeoverService({
    output,
    clock: time.clock,
    timers: time.timers,
    bus,
    screening: async () => config,
    secrets: () => opts.secrets ?? [],
    audit: async (entry) => void audit.push(entry),
    onSpoken: (_sessionId, text, by) => void transcript.push(`${by}: ${text}`),
  });
  const handover =
    opts.handover === undefined
      ? undefined
      : createLiveHandover({
          ring: async () => 'app',
          ...opts.handover,
          bus,
          timers: time.timers,
          screening: async () => config,
        });
  const safety = createSafetyFactories({
    limits,
    clock: time.clock,
    secrets: () => opts.secrets ?? [],
    internalNames: () => [],
  });
  const { host } = composeEvents({
    bus,
    meta: {
      scopeId: RIG_SLUG,
      channel: { id: 'channel.fake', kind: 'live' },
      clock: time.clock,
      runtimeId: 'voice_runtime.fake',
      session: (_id, mode) => ({ controls: service.controls(mode) }),
    },
    outcomeSink: { record: async (entry) => void outcomes.push(entry) } as OutcomeSink,
    host: ({ outcomeSink }) =>
      createConversationHost({
        loadConfig: async () => config,
        llm: async () => model,
        clock: time.clock,
        newId: () => `call-${++nextId}`,
        outcomeSink: outcomeSink as OutcomeSink,
        guardFactory: safety.guardFactory,
        monitorFactory(info) {
          rulesHashes.push(hashOf(info.rulesText));
          return safety.monitorFactory(info);
        },
        limits,
        wrapEngine: (inner) => withTakeover(inner, service, handover),
      }),
  });
  side.join(RIG_SLUG as Slug, {
    recording: {
      stop: async () => 'not_live',
      start: async () => {
        throw new RecordingStartError('not_live');
      },
    },
    takeover: service,
  });

  const services = {
    takeover: side.services.takeover,
    liveCalls: side.services.liveCalls,
  } as unknown as OperationServices;
  let server: ReturnType<typeof createOperatorServer> | undefined;

  return {
    time,
    config,
    model,
    voice,
    events,
    audit,
    transcript,
    outcomes,
    forwarded,
    service,
    services,
    host,
    /** The hash of the rules each session was built with, in order. */
    rulesHashes,

    async begin(mode: HostMode = 'screen') {
      const live = await host.begin({
        channelSessionRef: `fake-${nextId + 1}`,
        contact: { contactId: 'contact-fixture-1', assurance: 'claimed' },
        mode,
      });
      return caller(live);
    },

    ofType: <T extends ConversationEvent['type']>(type: T) =>
      events.filter((e): e is Extract<ConversationEvent, { type: T }> => e.type === type),

    /** `POST /api/v1/operations/<name>` on the real operator API. */
    async api(name: string, input: Record<string, unknown>) {
      server ??= track(
        createOperatorServer({
          version: 'test',
          host: '127.0.0.1',
          port: 0,
          logger: captureLogger().log,
          api: { readToken: async () => TOKEN, listReceptionists: async () => [] },
          control: createApiPlugin(operations, { home, services }),
        }),
      );
      const response = await server.inject({
        method: 'POST',
        url: `/api/v1/operations/${name}`,
        headers: bearer(TOKEN),
        payload: input,
      });
      return { status: response.statusCode, body: response.json() };
    },
  };
}

export const hashOf = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');

/** The caller's side of one live conversation. */
function caller(live: LiveConversation) {
  return {
    live,
    sessionId: live.sessionId,
    /** The caller says a line; resolves with what the model answered, empty while an operator holds the call. */
    async say(text: string): Promise<string[]> {
      const replies: string[] = [];
      for (const event of await runTurn(live.handler, partyTurn(live.sessionId, text))) {
        if (event.type !== 'reply') continue;
        replies.push(event.reply.parts.map((part) => (part.type === 'text' ? part.text : '')).join(''));
      }
      return replies;
    },
    hangUp: (): Promise<CallOutcome> => live.finish({ by: 'caller_hung_up' }),
  };
}

export const linesOf = (history: readonly HistoryMessage[]) => history.map((m) => `${m.role}: ${m.text}`);
