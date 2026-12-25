// A rig for the inside step (s18-notice): timers on a fake clock, and a fake model that answers from a script and
// records every input it was given. Placeholder data only.
import type { LlmAdapter, LlmRequest, LlmResponse } from '@cardea/conversation';
import { createEventBus } from '../../src/events/bus.js';
import type { CompanionEvent } from '../../src/events/types.js';
import {
  createInsideStep,
  type NoticeAnswer,
  type NoticeLimits,
  type NoticeSources,
  noticeEvents,
} from '../../src/meetings/companion/notice.js';

export interface FakeTimers {
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
  /** Moves the clock, firing every timer that falls due, in order. */
  advance(ms: number): void;
}

export function fakeTimers(start = Date.parse('2026-12-25T10:00:00.000Z')): FakeTimers {
  let now = start;
  let next = 1;
  const timers = new Map<number, { at: number; fn: () => void }>();
  return {
    now: () => now,
    setTimeout(fn, ms) {
      const id = next++;
      timers.set(id, { at: now + ms, fn });
      return id;
    },
    clearTimeout(handle) {
      timers.delete(handle as number);
    },
    advance(ms) {
      const end = now + ms;
      for (;;) {
        const due = [...timers.entries()].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (due === undefined) break;
        timers.delete(due[0]);
        now = due[1].at;
        due[1].fn();
      }
      now = end;
    },
  };
}

/** The text of every context part the model was given in one call. */
export const contextText = (req: LlmRequest<unknown>): string =>
  req.input.context.map((p) => (p.type === 'text' ? p.text : '')).join('\n');

export function fakeModel(
  answer: (req: LlmRequest<unknown>, call: number) => NoticeAnswer,
  usage = { inputTokens: 1_000, outputTokens: 100 },
): LlmAdapter & { calls: LlmRequest<unknown>[] } {
  const calls: LlmRequest<unknown>[] = [];
  return {
    id: 'fake-notice',
    calls,
    async generate<T>(req: LlmRequest<T>): Promise<LlmResponse<T>> {
      calls.push(req as LlmRequest<unknown>);
      return {
        value: answer(req as LlmRequest<unknown>, calls.length) as T,
        usage,
        finishReason: 'stop',
        model: 'fake',
      };
    },
  };
}

/** An inside step wired to a real bus, with the operator's stream of companion events collected. */
export function insideRig(opts: { model: LlmAdapter; sources: NoticeSources; limits?: Partial<NoticeLimits> }) {
  const timers = fakeTimers();
  const bus = createEventBus({ clock: timers });
  const events: CompanionEvent[] = [];
  bus.subscribeCompanion({ scopeId: 'studio' }, (e) => events.push(e));
  const step = createInsideStep({
    llm: opts.model,
    timers,
    sources: opts.sources,
    ...(opts.limits === undefined ? {} : { limits: opts.limits }),
    ...noticeEvents(bus, 'studio', 'mtg-0001'),
  });
  /** Says a line, then waits out the pause so the step runs, and lets its model call finish. */
  const say = async (text: string, pauseMs = 2_500) => {
    step.hear({ text });
    timers.advance(pauseMs);
    await step.settle();
  };
  return { timers, bus, events, step, say };
}
