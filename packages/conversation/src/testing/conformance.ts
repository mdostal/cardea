// A generic conformance harness (R0.14, D24): one suite per capability, run
// against any number of adapters. The caller passes the test framework in as
// a `Harness`, so this file imports no test framework (R0.17, B4.22).

/** A test framework's assertion entry, as the harness sees it. */
export type HarnessExpect = (value: unknown) => unknown;

/**
 * The three test framework functions a conformance suite uses, passed in by the caller.
 * Typed structurally, so the `vitest` module (or another runner) satisfies it as is.
 * `E` keeps the caller's own `expect` type, so a suite can annotate `h: Harness<typeof expect>`
 * and use its matchers without a cast.
 */
export interface Harness<E extends HarnessExpect = HarnessExpect> {
  describe(name: string, fn: () => void): void;
  it(name: string, fn: () => unknown | Promise<unknown>): void;
  expect: E;
}

/** One adapter a suite runs against: an id for the report, a factory for fresh instances and an optional teardown. */
export interface AdapterUnderTest {
  id: string;
  /** Creates one fresh instance of the adapter. */
  create(): Promise<unknown>;
  /** Releases what the adapter holds beyond its instances; runs once, after every test of the run. */
  dispose?(): Promise<void>;
}

/** A capability suite: registers its tests through `h` and gets each test's instances from `adapter()`. */
export type ConformanceSuite<E extends HarnessExpect = HarnessExpect> = (
  adapter: () => Promise<unknown>,
  h: Harness<E>,
) => void;

/** Runs one capability suite against one adapter inside its own `describe`. */
export type ConformanceRunner<E extends HarnessExpect = HarnessExpect> = (
  adapter: AdapterUnderTest,
  h: Harness<E>,
) => void;

function hasDispose(value: unknown): value is { dispose(): unknown } {
  return (
    (typeof value === 'object' || typeof value === 'function') &&
    value !== null &&
    typeof (value as { dispose?: unknown }).dispose === 'function'
  );
}

/** Disposes the instances in reverse creation order; every one is attempted and the first error is rethrown. */
async function disposeAll(instances: unknown[]): Promise<void> {
  let failure: { error: unknown } | undefined;
  for (const instance of instances.splice(0).reverse()) {
    if (!hasDispose(instance)) continue;
    try {
      await instance.dispose();
    } catch (error) {
      failure ??= { error };
    }
  }
  if (failure) throw failure.error;
}

/**
 * Defines the conformance suite of one capability, to be run against every adapter of it.
 *
 * The returned runner opens a `describe` named `<capability> conformance: <adapter id>` and calls
 * `suite` inside it. Each call of the suite's `adapter()` factory inside a test creates a fresh
 * instance and tracks it; when the test ends, pass or fail, every instance it created that has a
 * `dispose()` is disposed (which exercises the drain rule). A last test, `disposes cleanly`, calls
 * `AdapterUnderTest.dispose` once. A failing adapter fails only the tests of its own `describe`.
 *
 * Call the factory inside a test, not in the `describe` body, and do not run a suite's tests
 * concurrently: instances are tracked against the test that is running.
 *
 * @example
 * ```ts
 * // packages/<pkg>/test/greeter.conformance.ts: the one suite every greeter adapter must pass.
 * import { defineConformance, type Harness } from '@cardea/conversation/testing';
 * import type { expect } from 'vitest';
 *
 * interface Greeter { greet(name: string): Promise<string> }
 *
 * export const greeterConformance = defineConformance(
 *   'greeter',
 *   (adapter, h: Harness<typeof expect>) => {
 *     h.it('greets by name', async () => {
 *       const greeter = (await adapter()) as Greeter;
 *       h.expect(await greeter.greet('Ada')).toContain('Ada');
 *     });
 *   },
 * );
 *
 * // packages/<pkg>/test/greeters.test.ts: run it against each adapter.
 * import * as vitest from 'vitest';
 * for (const greeter of [plainGreeter, politeGreeter, cachedGreeter]) {
 *   greeterConformance({ id: greeter.id, create: () => greeter.create(scope, {}) }, vitest);
 * }
 * ```
 */
export function defineConformance<C extends string, E extends HarnessExpect = HarnessExpect>(
  capability: C,
  suite: ConformanceSuite<E>,
): ConformanceRunner<E> {
  return (adapter, h) => {
    h.describe(`${capability} conformance: ${adapter.id}`, () => {
      let current: unknown[] | undefined;
      const create = async (): Promise<unknown> => {
        const tracked = current;
        if (!tracked) throw new Error(`${capability} conformance: call adapter() inside a test`);
        const instance = await adapter.create();
        tracked.push(instance);
        return instance;
      };
      const it = (name: string, fn: () => unknown | Promise<unknown>): void => {
        h.it(name, async () => {
          const instances: unknown[] = [];
          current = instances;
          try {
            return await fn();
          } finally {
            if (current === instances) current = undefined;
            await disposeAll(instances);
          }
        });
      };
      suite(create, { describe: (name, fn) => h.describe(name, fn), it, expect: h.expect });
      h.it('disposes cleanly', async () => {
        await adapter.dispose?.();
      });
    });
  };
}
