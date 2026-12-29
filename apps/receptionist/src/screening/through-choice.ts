// Who the operator lets through, how long the phone rings and what happens when nobody answers (PANT-3738, D152).
// Pure, and beside the screening rules so the call path reads it without the settings model.
import type { HouseRules } from '../contracts/index.js';

/**
 * Who may be put through at all: only the always-through list, also an urgent caller, also a caller who fits, or
 * nobody. Each of the first three includes the ones before it.
 */
export const THROUGH_CHOICES = ['always_list', 'urgent', 'fit', 'nobody'] as const;
export type ThroughChoice = (typeof THROUGH_CHOICES)[number];

/** What happens when nobody takes the call: the caller leaves a message, or the next number is tried first. */
export const UNANSWERED_CHOICES = ['message', 'next'] as const;
export type UnansweredChoice = (typeof UNANSWERED_CHOICES)[number];

/** How long one phone rings, in seconds. */
export const RING_SECONDS = { default: 25, min: 10, max: 60 } as const;

/**
 * What the choice leaves of one call. `targets` false: this call has nobody to be put through to, whatever the model
 * asks for. `onlyUrgent`: the rules tell it that fitting is not enough.
 */
export function allowedThrough(
  choice: ThroughChoice,
  rules: Pick<HouseRules, 'caller' | 'urgent'>,
): { targets: boolean; onlyUrgent: boolean } {
  if (choice === 'nobody') return { targets: false, onlyUrgent: false };
  if (choice === 'fit' || rules.caller === 'always') return { targets: true, onlyUrgent: false };
  if (choice === 'always_list') return { targets: false, onlyUrgent: false };
  // Outside the urgent hours, or with no sign written down, nobody counts as urgent.
  const now = rules.urgent?.now === true;
  return { targets: now, onlyUrgent: now };
}
