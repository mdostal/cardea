// The call screen's one spend limit per call (s24-points, proposed D125 (4)). The points, ask and lookup steps
// share it: `screen.spend_cents` (default 40, range 5 to 300), separate from the inside step's
// `meetings.companion.spend_cents`, so neither can eat the other's budget. Spend is counted the way the s18 inside
// step counts it (`noticeCostCents`: an estimate, not the configured model's price; Cardea keeps no prices, D8).
//
// Code holds the limits, never a model: each step has a cap on its runs (points 60, asks 20, lookups 10), and once
// the spend reaches the limit every model step stops for the rest of the call. Each charge publishes the running
// spend as `screen.state` (the band's "Notes and answers: 12¢ of 40¢ so far"), and the stop publishes `screen.state`
// `stopped` with `spend_limit` for every step. Nothing here touches the listening gate, the room or the wall: the
// overview, the brief and the operator's own notes keep working.
import type { LlmResponse } from '@cardea/conversation';
import type { ConversationEventBus } from '../events/bus.js';
import { SCREEN_STEPS, type ScreenStep } from '../events/types.js';
import { noticeCostCents } from '../meetings/companion/notice.js';
import { SCREEN_SPEND_CENTS } from '../settings/screen.js';

/** The most model runs each step makes in one call, whatever the spend. */
export const SCREEN_STEP_RUNS: Readonly<Record<ScreenStep, number>> = Object.freeze({
  points: 60,
  ask: 20,
  lookup: 10,
});

export interface ScreenSpend {
  /** Whether `step` may make another model call: under the spend limit and under its own cap. */
  may(step: ScreenStep): boolean;
  /** Counts one model call of `step` and what it cost; at the limit every step stops. */
  charge(step: ScreenStep, usage: LlmResponse<unknown>['usage']): void;
  readonly spentCents: number;
  readonly limitCents: number;
  readonly runs: Readonly<Record<ScreenStep, number>>;
  /** True once the spend reached the limit: no model step runs again in this call. */
  readonly stopped: boolean;
}

const clamp = (value: number | undefined): number =>
  value === undefined || !Number.isFinite(value)
    ? SCREEN_SPEND_CENTS.default
    : Math.min(SCREEN_SPEND_CENTS.max, Math.max(SCREEN_SPEND_CENTS.min, Math.round(value)));

/** One call's spend. A publish that fails changes nothing: the limit is held here, not by the event. */
export function createScreenSpend(
  bus: Pick<ConversationEventBus, 'publishScreen'>,
  scope: { scopeId: string; meetingId: string },
  limitCents?: number,
): ScreenSpend {
  const limit = clamp(limitCents);
  const runs: Record<ScreenStep, number> = { points: 0, ask: 0, lookup: 0 };
  let spent = 0;
  let stopped = false;
  const capped = new Set<ScreenStep>();

  const publish = (step: ScreenStep, state: 'running' | 'stopped') => {
    try {
      bus.publishScreen({
        ...scope,
        type: 'screen.state',
        audience: 'operator_only',
        data: {
          step,
          state,
          ...(state === 'stopped' ? { reason: 'spend_limit' as const } : {}),
          spentCents: Math.round(spent),
          limitCents: limit,
        },
      });
    } catch {
      // An invalid event is counted by the bus and dropped.
    }
  };

  return {
    may(step) {
      return !stopped && runs[step] < SCREEN_STEP_RUNS[step];
    },
    charge(step, usage) {
      if (stopped) return;
      runs[step] += 1;
      spent += noticeCostCents(usage);
      if (spent >= limit) {
        stopped = true;
        for (const each of SCREEN_STEPS) publish(each, 'stopped');
        return;
      }
      if (runs[step] >= SCREEN_STEP_RUNS[step] && !capped.has(step)) {
        // The step's own cap, a spend limit in code: this step stops, the others go on.
        capped.add(step);
        publish(step, 'stopped');
        return;
      }
      publish(step, 'running');
    },
    get spentCents() {
      return spent;
    },
    limitCents: limit,
    get runs() {
      return { ...runs };
    },
    get stopped() {
      return stopped;
    },
  };
}
