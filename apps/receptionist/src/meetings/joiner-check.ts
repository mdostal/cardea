// What a joiner that runs beside Cardea adds to the meeting-join contract: what the operator starts
// before it can be used, and a check that it is there (j3-browser-join). Outside the contract on
// purpose: the runner never calls it. Setting a joiner up and `cardea doctor` do.

/** `ok`, or why not and what to do about it, in fixed words: never a service's own text. */
export type JoinerCheck = { ok: true } | { ok: false; reason: string; fix: string };

export interface CheckedJoiner {
  /** What the operator reads and runs before the joiner is added. Cardea runs none of it. */
  setup(): string;
  /** `reachable`: the service answers. `usable`: it also offers everything the joiner needs. */
  check(depth: 'reachable' | 'usable'): Promise<JoinerCheck>;
}

/** The check of a created joiner, or undefined when it has none. */
export function checkedJoiner(instance: unknown): CheckedJoiner | undefined {
  const { setup, check } = (instance ?? {}) as Partial<CheckedJoiner>;
  return typeof setup === 'function' && typeof check === 'function' ? (instance as CheckedJoiner) : undefined;
}
