// A meeting runner over scripted joiners, a fake clock and a scripted conversation (j3 tests).
// Invented meeting ids, example domains and the fictional number range only.

import type { ConversationHost, LiveConversation } from '../../src/contracts/index.js';
import { createEventBus } from '../../src/events/bus.js';
import type { MeetingStateEvent } from '../../src/events/types.js';
import {
  createMeetingRunner,
  type MeetingLogEntry,
  type MeetingRunnerClock,
  type MeetingRunnerDeps,
  type OrderedJoiner,
} from '../../src/meetings/runner.js';
import { createMemoryMeetingStore } from '../../src/meetings/store-port.js';
import {
  createScriptedConversation,
  type FakeModel,
  type ScriptedConversation,
} from '../support/scripted-conversation.js';
import { EXAMPLE_DIAL_DIGITS, EXAMPLE_DIAL_E164, EXAMPLE_TARGET_LINK } from '../support/scripted-joiner.js';

/** A fake clock whose timeouts and intervals fire only when `elapse` moves time. */
export function meetingClock(start = 1_000_000): MeetingRunnerClock & { elapse(ms: number): void; pending(): number } {
  let now = start;
  let nextId = 1;
  const timers = new Map<number, { fn: () => void; every?: number; due: number }>();
  return {
    now: () => now,
    setTimeout(fn, ms) {
      const id = nextId++;
      timers.set(id, { fn, due: now + ms });
      return id;
    },
    clearTimeout(handle) {
      timers.delete(handle as number);
    },
    setInterval(fn, ms) {
      const id = nextId++;
      timers.set(id, { fn, every: ms, due: now + ms });
      return id;
    },
    clearInterval(handle) {
      timers.delete(handle as number);
    },
    elapse(ms) {
      const end = now + ms;
      for (;;) {
        let soonest: [number, { fn: () => void; every?: number; due: number }] | undefined;
        for (const entry of timers)
          if (entry[1].due <= end && (!soonest || entry[1].due < soonest[1].due)) soonest = entry;
        if (!soonest) break;
        const [id, timer] = soonest;
        now = timer.due;
        if (timer.every === undefined) timers.delete(id);
        else timer.due += timer.every;
        timer.fn();
      }
      now = end;
    },
    pending: () => timers.size,
  };
}

export async function settle(n = 40): Promise<void> {
  for (let i = 0; i < n; i += 1) await new Promise<void>((resolve) => setImmediate(resolve));
}

export const SCOPE = 'front-desk';
export const MEETING_ID = 'meeting-0000-0001';
export const NAME = 'Example Desk';
export const ANSWERS_FOR = 'Example Studio';
export const SALT = 'meeting-test-salt';

export const LINK_TARGET = { platform: 'zoom' as const, link: EXAMPLE_TARGET_LINK };
export const DIAL_TARGET = {
  platform: 'zoom' as const,
  dialIn: { e164: EXAMPLE_DIAL_E164, digits: EXAMPLE_DIAL_DIGITS },
};

/** A host over scripted conversations; counts begins and model calls. */
export function fakeHost(model: FakeModel = () => ({ say: 'Noted.' })) {
  const conversations: ScriptedConversation[] = [];
  const begins: Parameters<ConversationHost['begin']>[0][] = [];
  let refuse = false;
  const host: ConversationHost = {
    async begin(init): Promise<LiveConversation> {
      begins.push(init);
      if (refuse) throw new Error('the receptionist is not responding');
      const conversation = createScriptedConversation(model, `meeting-conv-${conversations.length + 1}`);
      conversations.push(conversation);
      return conversation;
    },
  };
  return {
    host,
    begins,
    conversations,
    modelCalls: () => conversations.reduce((n, c) => n + c.modelCalls.length, 0),
    refuse() {
      refuse = true;
    },
  };
}

export function meetingRig(joiners: OrderedJoiner[], overrides: Partial<MeetingRunnerDeps> = {}) {
  const clock = meetingClock();
  const store = createMemoryMeetingStore();
  const bus = createEventBus({ clock });
  const events: MeetingStateEvent[] = [];
  bus.subscribeMeetings({ scopeId: SCOPE }, (event) => void events.push(event));
  const logs: MeetingLogEntry[] = [];
  const fake = fakeHost();
  const deps: MeetingRunnerDeps = {
    scopeId: SCOPE,
    receptionistName: NAME,
    answersFor: ANSWERS_FOR,
    salt: SALT,
    joiners,
    clock,
    store,
    host: fake.host,
    events: bus,
    admitWaitSeconds: 300,
    log: (entry) => void logs.push(entry),
    ...overrides,
  };
  const runner = createMeetingRunner(deps);
  return { runner, clock, store, bus, events, logs, fake, deps };
}
