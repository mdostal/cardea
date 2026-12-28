// A rig for the points step (s24-points): the step built as a live meeting builds it, in a real screen room on a real
// event bus, with the seat open (`sitting_in`), timers on a fake clock and a fake model that answers from a script
// and records every input. Invented meetings and text only.
import type { LlmAdapter, LlmRequest, LlmResponse } from '@cardea/conversation';
import { createEventBus } from '../../src/events/bus.js';
import type { ScreenEvent, ScreenStateEvent } from '../../src/events/types.js';
import { type PointsAnswer, roomPointsStep } from '../../src/screen/points.js';
import { createScreenRoom } from '../../src/screen/room.js';
import { fakeTimers } from '../companion/rig.js';

export const SCREEN_SLUG = 'studio';
export const SCREEN_MEETING = 'mtg-points';

/** The model's answer with every list empty but the ones given. */
export const answer = (part: Partial<PointsAnswer>): PointsAnswer => ({
  points: [],
  items: [],
  candidates: [],
  ...part,
});

export interface PointsModel extends LlmAdapter {
  calls: LlmRequest<unknown>[];
  /** Holds the next answers until `release` is called. */
  hold(): void;
  release(): void;
}

export function pointsModel(
  reply: (req: LlmRequest<unknown>, call: number) => PointsAnswer,
  usage = { inputTokens: 1_000, outputTokens: 100 },
): PointsModel {
  const calls: LlmRequest<unknown>[] = [];
  let held: Promise<void> | undefined;
  let open: (() => void) | undefined;
  return {
    id: 'fake-points',
    calls,
    hold() {
      held = new Promise((resolve) => {
        open = resolve;
      });
    },
    release() {
      open?.();
      held = undefined;
    },
    async generate<T>(req: LlmRequest<T>): Promise<LlmResponse<T>> {
      calls.push(req as LlmRequest<unknown>);
      const call = calls.length;
      if (held !== undefined) await held;
      return { value: reply(req as LlmRequest<unknown>, call) as T, usage, finishReason: 'stop', model: 'fake' };
    },
  };
}

/** The `[n] text` lines and the memory parts one call was given. */
export const partsOf = (req: LlmRequest<unknown> | undefined) =>
  (req?.input.context ?? []).map((p) => ({ origin: p.origin, text: p.type === 'text' ? p.text : '' }));

export function pointsRig(opts: { model: LlmAdapter; limitCents?: number; agenda?: readonly string[] }) {
  const timers = fakeTimers();
  const bus = createEventBus({ clock: timers });
  const room = createScreenRoom(bus);
  room.watch(SCREEN_SLUG);
  const events: ScreenEvent[] = [];
  bus.subscribeScreen({ scopeId: SCREEN_SLUG }, (e) => events.push(e));
  bus.publishMeeting({
    scopeId: SCREEN_SLUG,
    meetingId: SCREEN_MEETING,
    type: 'meeting.state',
    data: { state: 'sitting_in' },
  });
  const step = roomPointsStep(room, bus, {
    slug: SCREEN_SLUG,
    meetingId: SCREEN_MEETING,
    llm: opts.model,
    timers,
    limitCents: opts.limitCents ?? 40,
    ...(opts.agenda === undefined ? {} : { agenda: () => opts.agenda ?? [] }),
  });
  const wall = room.wall(SCREEN_SLUG, SCREEN_MEETING);
  /** A line said in the meeting, through the hearing path: to the wall and the step alike. */
  const hear = (text: string) => {
    wall.heard(text);
    step.hear({ text });
  };
  /** Says a line, waits out the pause so the step runs, and lets its model call finish. */
  const say = async (text: string, pauseMs = 1_500) => {
    hear(text);
    timers.advance(pauseMs);
    await step.settle();
  };
  const of = <K extends ScreenEvent['type']>(type: K) =>
    events.filter((e): e is Extract<ScreenEvent, { type: K }> => e.type === type);
  const drops = () =>
    of('screen.state')
      .filter((e: ScreenStateEvent) => e.data.dropped !== undefined)
      .map((e) => [e.data.dropped, e.data.dropReason]);
  return { timers, bus, room, wall, events, step, hear, say, of, drops };
}
