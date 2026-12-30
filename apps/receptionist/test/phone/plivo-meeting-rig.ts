// A Plivo line as a meeting joiner (PANT-4256), with nothing real but Cardea's own code: the bridge at the far end is
// scripted, Plivo's posts are signed as Plivo signs them, and its stream answers every checkpoint. One fake clock for
// the line, the conversation host and the runner. Numbers from the reserved ranges, meeting ids invented, no network.
import { createHmac, randomUUID } from 'node:crypto';
import type { TurnDecision } from '@cardea/conversation';
import { type PlivoWiring, plivoChannel, settingsSchema } from '../../src/adapters/channel/phone-plivo/adapter.js';
import type { Speech } from '../../src/adapters/channel/phone-plivo/media.js';
import type { LineFree } from '../../src/adapters/channel/phone-plivo/meeting.js';
import { createCallOwners } from '../../src/adapters/channel/phone-twilio/owners.js';
import type { DialLimits } from '../../src/adapters/numbers/plivo/adapter.js';
import { createCarrierSpeechRuntime } from '../../src/adapters/voice-runtime/carrier-speech/runtime.js';
import { createConversationHost } from '../../src/channels/host.js';
import { scriptedLlm } from '../../src/channels/scripted.js';
import type {
  ConversationHost,
  JoinResult,
  MeetingJoiner,
  MeetingJoinTarget,
  PublicSocket,
} from '../../src/contracts/index.js';
import { NumbersError } from '../../src/contracts/numbers.js';
import { meetingLimits } from '../../src/core/meetings-live.js';
import { createEventBus } from '../../src/events/bus.js';
import type { MeetingStateEvent } from '../../src/events/types.js';
import type { MeetingBehaviour } from '../../src/meetings/behaviour/behaviour.js';
import { createMeetingRunner, type MeetingLogEntry, type MeetingRunnerDeps } from '../../src/meetings/runner.js';
import { createMemoryMeetingStore } from '../../src/meetings/store-port.js';
import { phoneWiring } from '../../src/phone/wiring.js';
import { muLawEncode } from '../../src/room-sound/pcm.js';
import { createSafetyFactories } from '../../src/safety/factories.js';
import { meetingClock } from '../meetings/rig.js';
import { baseConfig } from '../screening/fixtures.js';
import { TEST_PUBLIC_URL, TEST_ROUTE_ID } from '../support/fake-carrier.js';
import { BRIDGE_NUMBER, OWN_NUMBER } from '../support/fake-meeting-dial.js';
import { wsHeaders } from '../support/fake-plivo.js';
import { CARRIER_TOKEN } from '../support/fake-providers.js';

export { BRIDGE_NUMBER, OWN_NUMBER };
export const MEETING_ID = 'meeting-0000-0001';
/** A meeting id, a pause of two commas and a passcode. */
export const DIGITS = '0000000000#,,4815162342#';
export const DIAL_IN = { platform: 'zoom' as const, dialIn: { e164: BRIDGE_NUMBER, digits: DIGITS } };
export const TARGET: MeetingJoinTarget = { ...DIAL_IN, displayName: 'Example Desk (AI assistant)' };
export const MAX_MINUTES = 240;
export const ADMIT_WAIT_SECONDS = 300;
export const SETTLE_SECONDS = 8;
export const MINUTE = 60_000;

export async function settle(rounds = 30): Promise<void> {
  for (let i = 0; i < rounds; i += 1) await new Promise<void>((resolve) => setImmediate(resolve));
}

type Channel = ReturnType<typeof plivoChannel>;
type Frame = { event: string; [key: string]: unknown };

/** One call Cardea placed, as Plivo and the bridge run it. */
export class BridgeCall {
  readonly uuid = randomUUID();
  /** What Plivo was told to do once the bridge picked up. */
  answerXml = '';
  /** Everything Cardea sent on the stream. */
  readonly sent: Frame[] = [];
  /** While true, what Cardea says is not reported as heard. */
  holdsPlayback = false;
  ended = false;
  private open = false;
  private toCardea: (text: string) => void = () => {};
  private readonly closers: (() => void)[] = [];
  private hear: ((text: string, last: boolean) => void) | undefined;
  private readonly unheard: string[] = [];
  private streamId = randomUUID();

  constructor(
    private readonly rig: { channel(): Channel; heardBy(): ((text: string, last: boolean) => void) | undefined },
    readonly request: string,
    readonly from: string,
    readonly to: string,
    readonly url: string,
    readonly limits: DialLimits | undefined,
  ) {}

  /** One signed post of Plivo's about this call. */
  async post(more: Record<string, string> = {}, token = CARRIER_TOKEN) {
    const { pathname } = new URL(this.url);
    const params = new URLSearchParams({
      CallUUID: this.uuid,
      RequestUUID: this.request,
      From: this.from,
      To: this.to,
      Direction: 'outbound',
      ...more,
    });
    params.sort();
    const signature = createHmac('sha256', token)
      .update(`${TEST_PUBLIC_URL + pathname}?${[...params].flat().join('')}.nonce`)
      .digest('base64');
    const pathSuffix = pathname.split('/').at(-1) ?? '';
    return this.rig.channel().routeHandlers.http?.[pathSuffix]?.({
      routeId: TEST_ROUTE_ID,
      method: 'POST',
      path: pathname,
      pathSuffix,
      query: '',
      headers: { 'x-plivo-signature-v3': signature, 'x-plivo-signature-v3-nonce': 'nonce' },
      rawBody: Buffer.from(params.toString()),
    });
  }

  /** The bridge picks up: Plivo asks what to do. */
  async answer(): Promise<string> {
    this.answerXml = String((await this.post({ Event: 'StartApp', CallStatus: 'in-progress' }))?.body);
    return this.answerXml;
  }

  /** The keys Plivo sends before the stream opens. */
  get tones(): string | undefined {
    return this.answerXml.match(/<DTMF async="false">([^<]*)<\/DTMF>/)?.[1];
  }

  /** The tones are out and the stream opens. `ticket` stands in for a stream somebody else opens. */
  async connect(ticket = this.answerXml.match(/extraHeaders="([^"]+)"/)?.[1]): Promise<void> {
    const path = new URL(this.answerXml.match(/>(wss:[^<]+)</)?.[1] ?? '').pathname;
    this.open = true;
    const socket: PublicSocket = {
      onMessage: (cb) => {
        this.toCardea = cb;
      },
      onClose: (cb) => void this.closers.push(cb),
      send: (text) => {
        const frame = JSON.parse(text) as Frame;
        this.sent.push(frame);
        if (frame.event === 'checkpoint' && !this.holdsPlayback) setImmediate(() => this.played(frame.name));
      },
      close: () => this.closeStream(),
      isOpen: () => this.open,
    };
    this.rig.channel().routeHandlers.ws?.media?.(socket, {
      method: 'GET',
      routeId: TEST_ROUTE_ID,
      pathSuffix: 'media',
      path,
      query: '',
      headers: wsHeaders(path),
    });
    await settle();
    this.toCardea(
      JSON.stringify({ event: 'start', start: { callId: this.uuid, streamId: this.streamId }, extra_headers: ticket }),
    );
    await settle();
    this.hear = this.rig.heardBy();
    for (const text of this.unheard.splice(0)) this.hear?.(text, true);
  }

  async pickUp(): Promise<void> {
    await this.answer();
    await this.connect();
  }

  get streaming(): boolean {
    return this.open;
  }

  private played(name: unknown): void {
    if (this.open) this.toCardea(JSON.stringify({ event: 'playedStream', streamId: this.streamId, name }));
  }

  /** What was held back is reported as heard. */
  async heardAll(): Promise<void> {
    this.holdsPlayback = false;
    this.played(this.sent.findLast(({ event }) => event === 'checkpoint')?.name);
    await settle();
  }

  /** Words on the line: the bridge's own or somebody's. */
  async says(text: string): Promise<void> {
    this.hear?.(text, true);
    await settle();
  }

  /** Sound on the line, 8 kHz. */
  sound(samples: Int16Array): void {
    this.toCardea(
      JSON.stringify({
        event: 'media',
        streamId: this.streamId,
        media: { track: 'inbound', payload: muLawEncode(samples).toString('base64') },
      }),
    );
  }

  /** The keys pressed on the open stream, in order. */
  get pressed(): unknown[] {
    return this.sent.filter(({ event }) => event === 'sendDTMF').map(({ dtmf }) => dtmf);
  }

  closeStream(): void {
    if (!this.open) return;
    this.open = false;
    for (const cb of this.closers.splice(0)) cb();
  }

  /** The call ends, by the bridge, by the line or because Plivo was told to. */
  async over(cause = 'NORMAL_CLEARING'): Promise<void> {
    if (this.ended) return;
    this.ended = true;
    this.closeStream();
    await this.post({ Event: 'Hangup', CallStatus: 'completed', HangupCause: cause });
    await settle();
  }
}

export interface PlivoRigOptions {
  decisions?: readonly TurnDecision[];
  allowedCountries?: readonly string[];
  /** Whether the account has a call for the meeting; asked with the operator's permission for the last one. */
  lineFree?: LineFree;
  /** The service behind the line has nobody to hear or speak. */
  deaf?: boolean;
  runner?: Partial<MeetingRunnerDeps>;
  /** How it behaves; its rules go around every conversation, as the service does it. */
  behaviour?: (clock: { now(): number }) => MeetingBehaviour;
}

export function plivoRig(opts: PlivoRigOptions = {}) {
  const clock = meetingClock();
  const config = baseConfig();
  const limits = meetingLimits(MAX_MINUTES, true);
  const owners = createCallOwners();
  const calls: BridgeCall[] = [];
  /** What Plivo was told to end, in order: `call:<uuid>` or `request:<uuid>`. */
  const ended: string[] = [];
  const spoken: string[] = [];
  const warnings: unknown[] = [];
  const answers = { full: false, down: false };
  let receive: ((text: string, last: boolean) => void) | undefined;
  let current: Channel;
  let nextId = 0;

  const speech: Speech = {
    greets: true,
    ...(opts.deaf ? { deaf: true } : {}),
    listen: (cb) => {
      receive = cb;
      return { audio() {}, close() {} };
    },
    speak: async (text) => {
      spoken.push(text);
      return Buffer.alloc(1600, 0x80);
    },
  };
  const numbers = {
    async dial(from: string, to: string, url: string, dialLimits?: DialLimits): Promise<string> {
      if (answers.full) throw new NumbersError('quota', 'Concurrency Limit Breached');
      if (answers.down) throw new NumbersError('unavailable', 'no answer');
      const request = randomUUID();
      calls.push(
        new BridgeCall({ channel: () => current, heardBy: () => receive }, request, from, to, url, dialLimits),
      );
      return request;
    },
    async hangUp(id: string): Promise<void> {
      const call = calls.find(({ uuid }) => uuid === id);
      if (call === undefined || call.ended) throw new NumbersError('not_found', 'no such call');
      ended.push(`call:${id}`);
      setImmediate(() => void call.over());
    },
    async cancel(id: string): Promise<void> {
      const call = calls.find(({ request }) => request === id);
      if (call === undefined || call.ended) throw new NumbersError('not_found', 'no such request');
      ended.push(`request:${id}`);
      call.ended = true;
    },
  };

  const safety = createSafetyFactories({
    limits,
    clock,
    secrets: () => [CARRIER_TOKEN],
    internalNames: () => [],
  });
  const host: ConversationHost = createConversationHost({
    loadConfig: async () => config,
    llm: async () => scriptedLlm(opts.decisions ?? []),
    clock,
    newId: () => `meeting-conv-${String(++nextId).padStart(4, '0')}`,
    outcomeSink: { async record() {} },
    guardFactory: safety.guardFactory,
    monitorFactory: safety.monitorFactory,
    limits,
  });

  let counted: () => number = () => 0;
  /** Builds a line as a settings change does: the new one gets Plivo's posts from now on. */
  const build = () => {
    const wiring = phoneWiring({
      settings: {
        publicBaseUrl: async () => TEST_PUBLIC_URL,
        contactSalt: async () => 'meeting-test-salt',
        screening: async () => config,
      },
      runtime: createCarrierSpeechRuntime({ clock, timers: clock }),
      clock,
      timers: clock,
      log: { warn: (fields, msg) => void warnings.push({ fields, msg }) },
    }) as PlivoWiring;
    const channel = plivoChannel(
      'front-desk',
      settingsSchema.parse({ numberE164: OWN_NUMBER }),
      {
        ...wiring,
        host,
        owners,
        countCalls: (legs) => {
          counted = legs;
          return () => {};
        },
        dialsMeetings: {
          routeId: async () => TEST_ROUTE_ID,
          allowedCountries: opts.allowedCountries ?? ['US'],
          maxMinutes: MAX_MINUTES,
          admitWaitSeconds: ADMIT_WAIT_SECONDS,
          settleSeconds: SETTLE_SECONDS,
          numbers: async () => numbers,
          lineFree: opts.lineFree ?? (async () => true),
        },
      },
      speech,
      async () => CARRIER_TOKEN,
    );
    const abort = new AbortController();
    const running = channel.run(host, abort.signal);
    current = channel;
    return {
      channel,
      async stop() {
        await channel.stop();
        abort.abort();
        await running;
      },
      async release() {
        abort.abort();
        await running;
      },
    };
  };
  const first = build();
  const joiner = first.channel as Channel & MeetingJoiner;

  const store = createMemoryMeetingStore();
  const bus = createEventBus({ clock });
  const events: MeetingStateEvent[] = [];
  bus.subscribeMeetings({ scopeId: 'front-desk' }, (event) => void events.push(event));
  const logs: MeetingLogEntry[] = [];
  const behaviour = opts.behaviour?.(clock);
  const runner = createMeetingRunner({
    scopeId: 'front-desk',
    receptionistName: 'Example Desk',
    answersFor: 'Example Studio',
    salt: 'meeting-test-salt',
    // As the service opens them: after a settings change the channel is another one.
    joiners: [{ id: 'channel.phone-plivo', joiner, current: async () => current as Channel & MeetingJoiner }],
    clock,
    store,
    host: behaviour?.wrap(host) ?? host,
    events: bus,
    admitWaitSeconds: ADMIT_WAIT_SECONDS,
    log: (entry) => void logs.push(entry),
    ...opts.runner,
  });

  const elapse = async (ms: number): Promise<void> => {
    clock.elapse(ms);
    await settle();
  };
  /** Longer stretches, in steps, so what one step started is there for the next. */
  const pass = async (ms: number, step = 20_000): Promise<void> => {
    for (let left = ms; left > 0; left -= step) await elapse(Math.min(step, left));
  };
  const last = (): BridgeCall => {
    const call = calls.at(-1);
    if (call === undefined) throw new Error('no call was placed');
    return call;
  };
  /** The call placed last is picked up and lets the receptionist in. */
  const letIn = async (): Promise<BridgeCall> => {
    await last().pickUp();
    await elapse(SETTLE_SECONDS * 1000 + 500);
    return last();
  };

  return {
    ...first,
    joiner,
    clock,
    calls,
    ended,
    spoken,
    warnings,
    answers,
    owners,
    events,
    logs,
    store,
    runner,
    behaviour,
    build,
    elapse,
    pass,
    last,
    letIn,
    counted: () => counted(),
    /** One `join` called directly, with what it settled with. */
    join(target: MeetingJoinTarget = TARGET, more: Partial<Parameters<typeof joiner.join>[0]> = {}) {
      const state: { result?: JoinResult; waiting: number; ids: string[] } = { waiting: 0, ids: [] };
      const abort = new AbortController();
      const done = joiner
        .join({
          meetingId: MEETING_ID,
          target,
          signal: abort.signal,
          onWaiting: () => {
            state.waiting += 1;
          },
          onCall: (id) => void state.ids.push(id),
          ...more,
        })
        .then((result) => {
          state.result = result;
          return result;
        });
      return { state, done, abort };
    },
    traces: () => JSON.stringify([warnings, events, logs]),
  };
}
