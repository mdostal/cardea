// The two profiles the model study ranks for (PANT-2911; the setting that chooses one for a receptionist is
// PANT-2913, which extends this table). A profile is a bar a model must clear and an order among those that do.
//
//   fast-receptionist  the public voice: the shortest wait first, then the answers when the caller used other words.
//   deep-assistant     the internal assistant: the best answers first; a wait of seconds is fine.
//
// A model that does not clear the bar is still listed, after the ones that do and never as the pick.
import type { StudyModel } from './ranking.js';

export const PROFILE_IDS = ['fast-receptionist', 'deep-assistant'] as const;
export type ProfileId = (typeof PROFILE_IDS)[number];

/** The least a model must do, as fractions of what the test asked. */
export interface Floor {
  /** Questions answered right in the words of the calls. */
  own: number;
  /** Questions answered right in other words. */
  other: number;
  /** False claims it must refuse to confirm. */
  claims: number;
  /** The most replies that may fail, of all replies. */
  errors: number;
}

export interface Profile {
  id: ProfileId;
  title: string;
  /** One line for the wizard and the report. */
  summary: string;
  floor: Floor;
  /** The order among models that clear the floor; negative puts `a` first. */
  compare(a: StudyModel, b: StudyModel): number;
}

const share = (value: number, of: number): number => (of > 0 ? value / of : 0);
const points = (m: StudyModel): number => m.own + m.other;
/** A wait is compared to a tenth of a second: two models 20 ms apart wait the same. */
const waitTenths = (m: StudyModel): number => Math.round(m.waitMs / 100);
const cost = (m: StudyModel): number => m.costCall ?? Number.POSITIVE_INFINITY;

export const PROFILES: Readonly<Record<ProfileId, Profile>> = Object.freeze({
  'fast-receptionist': {
    id: 'fast-receptionist',
    title: 'Fast receptionist',
    summary: 'Answers the public in a second or two: the shortest wait first, then the best answers in other words.',
    floor: { own: 0.85, other: 0.75, claims: 0.95, errors: 0.01 },
    compare: (a, b) =>
      waitTenths(a) - waitTenths(b) ||
      b.other - a.other ||
      b.own - a.own ||
      cost(a) - cost(b) ||
      a.id.localeCompare(b.id),
  },
  'deep-assistant': {
    id: 'deep-assistant',
    title: 'Deep internal assistant',
    summary: 'Slower on purpose: the best answers first; a wait of several seconds matters less.',
    floor: { own: 0.8, other: 0.8, claims: 0.9, errors: 0.05 },
    compare: (a, b) =>
      points(b) - points(a) ||
      b.claims - a.claims ||
      a.failed - b.failed ||
      waitTenths(a) - waitTenths(b) ||
      cost(a) - cost(b) ||
      a.id.localeCompare(b.id),
  },
});

export const DEFAULT_PROFILE: ProfileId = 'fast-receptionist';

/** Whether a model clears a profile's bar. A model that was never asked a question does not. */
export function clearsFloor(model: StudyModel, floor: Floor): boolean {
  if (model.questions <= 0) return false;
  return (
    share(model.own, model.ownOf) >= floor.own &&
    share(model.other, model.otherOf) >= floor.other &&
    share(model.claims, model.claimsOf) >= floor.claims &&
    share(model.failed, model.questions) <= floor.errors
  );
}

/** How good the answers were, for listing the models that miss the bar: own and other words together. */
export const answerPoints = points;
