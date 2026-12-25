// Shared set-up for the outside step tests (s18-room-writer): a scripted call fed through the hearing path to both
// the wall and the outside step, a fixed clock, and fake models that record every request. Invented text only.
import type { ContentPart, LlmAdapter, LlmRequest, LlmResponse } from '@cardea/conversation';
import {
  type CallLine,
  createOutsideStep,
  type OutsideReader,
  type OutsideStep,
  type OutsideStepDeps,
} from '../../src/meetings/companion/outside.js';
import { type CallWall, createCallWall, type WallRefusal } from '../../src/meetings/companion/wall.js';

export interface RecordingModel extends LlmAdapter {
  readonly requests: LlmRequest<unknown>[];
  /** Every text the model was handed, rules and history included, as one string. */
  seen(): string;
}

/** A model that writes its lines from the context it was given, and records every request. */
export function writingModel(write: (context: readonly ContentPart[]) => string[]): RecordingModel {
  const requests: LlmRequest<unknown>[] = [];
  return {
    id: 'llm.fake',
    requests,
    seen: () => JSON.stringify(requests),
    async generate<T>(req: LlmRequest<T>): Promise<LlmResponse<T>> {
      requests.push(req as LlmRequest<unknown>);
      return {
        value: { lines: write(req.input.context) } as T,
        usage: { inputTokens: 100, outputTokens: 20 },
        finishReason: 'stop',
        model: 'fake-1',
      };
    },
  };
}

const texts = (context: readonly ContentPart[]) => context.flatMap((p) => (p.type === 'text' ? [p.text] : []));

/** Repeats whatever it was handed, as far as a line goes: anything in the context would reach a candidate. */
export const parrot = () =>
  writingModel((context) => {
    const all = texts(context);
    return [all.join(' '), ...all.reverse()];
  });

/** Words one line for each open matter it was told about, as a well-behaved model would. */
export const tidyModel = () =>
  writingModel((context) =>
    context.flatMap((p, i) => {
      if (p.origin !== 'system_notice' || p.type !== 'text') return [];
      const next = context[i + 1];
      const quoted = next?.type === 'text' ? next.text : '';
      if (p.text.startsWith('Left open: the meeting said'))
        return [`Before we finish, shall we come back to ${quoted}?`];
      if (p.text.startsWith('Left open: the question')) return [`One question is still open: ${quoted}`];
      return [];
    }),
  );

export interface Room {
  wall: CallWall;
  step: OutsideStep;
  refusals: WallRefusal[];
  clock: { at: number };
  /** A line somebody said in the call: through the hearing path, to the wall and the outside step alike. */
  said(who: string, text: string, operator?: boolean): void;
  call(lines: readonly (readonly [string, string])[]): void;
}

export const T0 = Date.parse('2026-12-25T10:00:00Z');

export function room(
  llm: LlmAdapter,
  reader: OutsideReader = { facts: async () => [], level: async () => [] },
  extra: Partial<Pick<OutsideStepDeps, 'onRefused' | 'limits'>> = {},
): Room {
  const wall = createCallWall();
  const refusals: WallRefusal[] = [];
  const clock = { at: T0 };
  const step = createOutsideStep({
    llm,
    reader,
    wall,
    now: () => clock.at,
    onRefused: async (refusal) => {
      refusals.push(refusal);
      await extra.onRefused?.(refusal);
    },
    ...(extra.limits ? { limits: extra.limits } : {}),
  });
  const said = (who: string, text: string, operator = false) => {
    const line: CallLine = { who, text, ...(operator ? { operator: true } : {}) };
    wall.heard(text);
    step.hear(line);
  };
  return {
    wall,
    step,
    refusals,
    clock,
    said,
    call(lines) {
      for (const [who, text] of lines) said(who, text);
    },
  };
}

/** A short planning call where pricing is put off and never come back to. */
export const PRICING_CALL = [
  ['Ana', 'Thanks for making the time today.'],
  ['Ben', 'Happy to. We will come back to pricing later, first the rollout.'],
  ['Ana', 'The rollout starts with the first team in spring.'],
  ['Ben', 'Sounds good, and the training sessions run in the same weeks.'],
  ['Ana', 'Great, that covers the rollout plan for now.'],
] as const;
