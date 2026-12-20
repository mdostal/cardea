// The spend cap of a run: what has been spent on providers, and whether the next step still fits.
// A run stops at the cap: a step whose estimate does not fit is skipped and written down as such.

/** Thrown when a step cannot go on without passing the cap. */
export class CapReached extends Error {
  constructor(
    readonly spentUsd: number,
    readonly capUsd: number,
  ) {
    super(`the spend cap of $${capUsd.toFixed(2)} is reached ($${spentUsd.toFixed(2)} spent)`);
    this.name = 'CapReached';
  }
}

export class SpendMeter {
  #spent = 0;

  constructor(readonly capUsd: number) {
    if (!(capUsd >= 0)) throw new RangeError('the spend cap must be zero or more US dollars');
  }

  get spentUsd(): number {
    return this.#spent;
  }

  get remainingUsd(): number {
    return Math.max(0, this.capUsd - this.#spent);
  }

  /** Whether a step estimated at `usd` still fits under the cap. */
  fits(usd: number): boolean {
    return this.#spent + usd <= this.capUsd;
  }

  /** Records what a step spent. The step that crosses the cap is allowed to finish: the next one is refused. */
  charge(usd: number): void {
    if (Number.isFinite(usd) && usd > 0) this.#spent += usd;
  }

  /** Throws `CapReached` when the cap is already used up, for a loop to stop on between calls. */
  assertOpen(): void {
    if (this.#spent >= this.capUsd) throw new CapReached(this.#spent, this.capUsd);
  }
}
