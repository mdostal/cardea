// A rig for the ask step (s24-ask-cardea): the step built as a live meeting builds it, in a real screen room on a
// real event bus, with the seat open (`sitting_in`) and a fake model that answers from a script, records every input
// and can be held. Invented meetings and text only.
import type { LlmAdapter, LlmRequest, LlmResponse } from '@cardea/conversation';
import { createEventBus } from '../../src/events/bus.js';
import type { ScreenEvent } from '../../src/events/types.js';
import { type AskAnswer, type AskSources, roomAskStep } from '../../src/screen/ask.js';
import { createScreenRoom } from '../../src/screen/room.js';
import { fakeTimers } from '../companion/rig.js';

export const ASK_SLUG = 'studio';
export const ASK_MEETING = 'mtg-ask';

export interface AskModel extends LlmAdapter {
  calls: LlmRequest<unknown>[];
  /** Holds the next answers until `release` is called. */
  hold(): void;
  release(): void;
}

export function askModel(reply: (req: LlmRequest<unknown>, call: number) => AskAnswer): AskModel {
  const calls: LlmRequest<unknown>[] = [];
  let held: Promise<void> | undefined;
  let open: (() => void) | undefined;
  return {
    id: 'fake-ask',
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
      return {
        value: reply(req as LlmRequest<unknown>, call) as T,
        usage: { inputTokens: 1_000, outputTokens: 100 },
        finishReason: 'stop',
        model: 'fake',
      };
    },
  };
}

export function askRig(opts: { model: LlmAdapter; sources?: AskSources; limitCents?: number; afterStop?: boolean }) {
  const timers = fakeTimers();
  const bus = createEventBus({ clock: timers });
  const room = createScreenRoom(bus);
  room.watch(ASK_SLUG);
  const events: ScreenEvent[] = [];
  bus.subscribeScreen({ scopeId: ASK_SLUG }, (e) => events.push(e));
  bus.publishMeeting({
    scopeId: ASK_SLUG,
    meetingId: ASK_MEETING,
    type: 'meeting.state',
    data: { state: 'sitting_in' },
  });
  const step = roomAskStep(room, bus, {
    slug: ASK_SLUG,
    meetingId: ASK_MEETING,
    llm: opts.model,
    limitCents: opts.limitCents ?? 40,
    ...(opts.sources === undefined ? {} : { sources: opts.sources }),
    ...(opts.afterStop === undefined ? {} : { afterStop: opts.afterStop }),
  });
  const wall = room.wall(ASK_SLUG, ASK_MEETING);
  /** A line said in the meeting, through the hearing path: to the wall and the step alike. */
  const hear = (text: string) => {
    wall.heard(text);
    step.hear({ text });
  };
  const of = <K extends ScreenEvent['type']>(type: K) =>
    events.filter((e): e is Extract<ScreenEvent, { type: K }> => e.type === type);
  /** The question through the room, as `screen.ask` sends it. */
  const ask = (question: string) => room.access(ASK_SLUG).ask(ASK_MEETING, question);
  const shown = () => room.access(ASK_SLUG).meeting(ASK_MEETING);
  return { timers, bus, room, wall, events, step, hear, of, ask, shown };
}
