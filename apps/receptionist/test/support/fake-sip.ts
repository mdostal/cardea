// A fake LiveKit SIP service and a local SIP test peer (PANT-3025): the trunk, the dispatch rule and the
// forward as `SipControl` sees them, in memory, and a caller who rings the line through a `FakeVoiceWorker`
// the way livekit-sip and the worker would put a call in its room. No LiveKit, no SIP. Test-only.
import { createSipLine, type SipCallWiring, type SipLine } from '../../src/adapters/channel/phone-sip/calls.js';
import type {
  DialResult,
  SipCaller,
  SipControl,
  SipProvisioned,
  SipTrunkSpec,
} from '../../src/adapters/channel/phone-sip/control.js';
import type { SipForwardMode } from '../../src/adapters/channel/phone-sip/presets.js';
import type { CallOutcome, ConversationHost, ForwardTargetResolver } from '../../src/contracts/index.js';
import { FakeVoiceWorker } from './fake-voice-link.js';
import { fakeClock } from './scripted-conversation.js';

export const SIP_FIXTURE_NUMBER = '+13125550100';
export const SIP_FIXTURE_CALLER = '+13125550101';
export const SIP_FIXTURE_TARGET = '+13125550102';

export function sipTrunkFixture(slug = 'example'): SipTrunkSpec {
  return {
    slug,
    host: 'sip.example.com',
    transport: 'udp',
    numbers: [SIP_FIXTURE_NUMBER],
    username: 'example-user',
    password: 'example-password',
    allowedAddresses: [],
  };
}

export interface FakeSipControl extends SipControl {
  readonly provisioned: SipTrunkSpec[];
  readonly released: SipProvisioned[];
  readonly refers: Array<{ room: string; identity: string; e164: string }>;
  readonly dials: Array<{ room: string; trunk: string; e164: string; from: string | undefined }>;
  readonly deleted: string[];
  /** Puts a SIP caller in `room`, as livekit-sip does on an INVITE. */
  ring(room: string, caller: SipCaller): void;
  /** Whether a bridged forward is still up; set false to hang it up. */
  up: boolean;
}

export function fakeSipControl(opts: { dial?: DialResult | Error; refer?: Error } = {}): FakeSipControl {
  const callers = new Map<string, SipCaller>();
  const control: FakeSipControl = {
    provisioned: [],
    released: [],
    refers: [],
    dials: [],
    deleted: [],
    up: true,
    ring: (room, caller) => callers.set(room, caller),
    async provision(spec) {
      control.provisioned.push(spec);
      return { inboundTrunkId: 'ST_in', outboundTrunkId: 'ST_out', dispatchRuleId: 'SDR_1' };
    },
    async release(ids) {
      control.released.push(ids);
    },
    caller: async (room) => callers.get(room),
    async refer(room, identity, e164) {
      control.refers.push({ room, identity, e164 });
      if (opts.refer) throw opts.refer;
    },
    async dial(room, trunk, e164, from) {
      control.dials.push({ room, trunk, e164, from });
      if (opts.dial instanceof Error) throw opts.dial;
      return opts.dial ?? 'answered';
    },
    bridged: async () => control.up,
    async deleteRoom(room) {
      control.deleted.push(room);
      callers.delete(room);
    },
  };
  return control;
}

/** A resolver with the one fixture target. */
export function fixtureTargets(id = 'studio-desk'): ForwardTargetResolver {
  return {
    resolve: async (targetId) =>
      targetId === id ? { id, label: 'the studio desk', e164: SIP_FIXTURE_TARGET } : undefined,
  };
}

/** Lets every pending promise and socket-like callback run (macrotask turns, not only microtasks). */
export async function drain(rounds = 20): Promise<void> {
  for (let i = 0; i < rounds; i++) await new Promise<void>((resolve) => setImmediate(resolve));
}

export interface SipRig {
  line: SipLine;
  control: FakeSipControl;
  outcomes: CallOutcome[];
  time: ReturnType<typeof fakeClock>;
  /** A local SIP test peer rings the line: livekit-sip puts it in a room and the worker joins it. */
  call(caller?: SipCaller | null): Promise<FakeVoiceWorker & { room: string }>;
}

let nextRoom = 1;

export async function sipRig(
  host: ConversationHost,
  opts: {
    forwardMode?: SipForwardMode;
    maxConcurrentCalls?: number;
    control?: FakeSipControl;
    targets?: ForwardTargetResolver;
  } = {},
): Promise<SipRig> {
  const time = fakeClock();
  const control = opts.control ?? fakeSipControl();
  const outcomes: CallOutcome[] = [];
  const trunk = sipTrunkFixture();
  const line = createSipLine({
    trunk,
    forwardMode: opts.forwardMode ?? 'bridge',
    maxConcurrentCalls: opts.maxConcurrentCalls ?? 3,
  });
  const wiring: SipCallWiring = {
    host,
    salt: 'example-salt',
    targets: opts.targets ?? fixtureTargets(),
    labelOf: (id) => (id === 'studio-desk' ? 'the studio desk' : undefined),
    timers: time.timers,
    onOutcome: (outcome) => outcomes.push(outcome),
  };
  await line.serve(control, wiring);
  return {
    line,
    control,
    outcomes,
    time,
    async call(caller = { identity: 'sip_caller', number: SIP_FIXTURE_CALLER }) {
      const room = `${line.roomPrefix}${nextRoom++}`;
      if (caller) control.ring(room, caller);
      const worker = Object.assign(new FakeVoiceWorker(), { room });
      line.accept(room, worker.link);
      await drain();
      return worker;
    },
  };
}

/** The caller says `text` and waits for the receptionist's whole answer, or for the call to end. */
export async function sayAndHear(worker: FakeVoiceWorker, text: string, timeoutMs = 120_000): Promise<void> {
  const done = (): number => worker.received.filter((m) => m.t === 'turn_done').length;
  const before = done();
  worker.say(text);
  const deadline = Date.now() + timeoutMs;
  while (worker.isOpen() && done() === before) {
    if (Date.now() > deadline) throw new Error('the SIP call gave no answer in time');
    await drain(1);
  }
  await drain();
}
