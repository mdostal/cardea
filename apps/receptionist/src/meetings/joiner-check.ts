// What a joiner that needs something outside Cardea adds to the meeting-join contract: what the operator
// reads and starts before it can be used, and a check that it is there (j3-browser-join,
// j3-hosted-bot-join). Outside the contract on purpose: the runner never calls it. Setting a joiner up
// and `cardea doctor` do.
import type { Secret } from '@cardea/conversation';
import type { MeetingPlatform } from '../contracts/meeting.js';

/**
 * `ok`, or why not and what to do about it, in fixed words: never a service's own text. `says` is what
 * `cardea doctor` reports when it is ok.
 */
export type JoinerCheck = { ok: true; says?: string } | { ok: false; reason: string; fix: string };

/**
 * How much is checked. `reachable`: what `cardea doctor` can see without using the joiner. `prepared`:
 * what has to be there before its secrets are asked for. `usable`: everything, with the secrets.
 */
export type JoinerCheckDepth = 'reachable' | 'prepared' | 'usable';

export interface CheckedJoiner {
  accountStatus?(signIn: boolean): Promise<import('./account.js').AccountStatus>;
  /** What the operator reads, and runs if it says so, before the joiner is added. Cardea runs none of it. */
  setup(): string;
  /**
   * Whether it can go into a meeting of this platform by its link as things stand now, where that depends on
   * something outside Cardea. Absent: it can wherever its `canJoin` takes the link.
   */
  reaches?(platform: MeetingPlatform): Promise<boolean>;
  /** What a person has to agree to, in words of its own, before anything else is asked. */
  readonly acknowledge?: string;
  /** `typed` are secrets a person gave just now, not stored yet. */
  check(depth: JoinerCheckDepth, typed?: ReadonlyMap<string, Secret>): Promise<JoinerCheck>;
}

/** The check of a created joiner, or undefined when it has none. */
export function checkedJoiner(instance: unknown): CheckedJoiner | undefined {
  const { setup, check } = (instance ?? {}) as Partial<CheckedJoiner>;
  return typeof setup === 'function' && typeof check === 'function' ? (instance as CheckedJoiner) : undefined;
}
