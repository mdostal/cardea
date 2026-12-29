// Clean-up of the shared test helpers (PANT-4061). The application project loads a module once per worker
// and shares it between test files, while Vitest's own afterEach belongs to the file that called it: a
// helper that called it as it loaded would clean up for the first file only. A helper registers here
// instead, and test/setup.ts runs all of it after every test of every file, newest first.
type Cleanup = () => unknown;

// On the process and not in this module, so a test that resets the module registry cannot lose it.
const KEY = Symbol.for('cardea.test.fixture-cleanup');
const shared = globalThis as { [KEY]?: Cleanup[] };
shared[KEY] ??= [];
const callbacks: Cleanup[] = shared[KEY];

export function fixtureCleanup(callback: Cleanup): void {
  callbacks.unshift(callback);
}

/** Runs every clean-up, also after one failed; throws what failed. */
export async function cleanFixtures(): Promise<void> {
  const errors: unknown[] = [];
  for (const callback of [...callbacks]) {
    try {
      await callback();
    } catch (error) {
      errors.push(error);
    }
  }
  if (errors.length === 1) throw errors[0];
  if (errors.length > 1) throw new AggregateError(errors, 'Fixture clean-up failed');
}
