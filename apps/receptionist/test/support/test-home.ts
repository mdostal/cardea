// The one place a test helper learns where its scratch home is. The root test setup (`test/setup.ts`)
// gives every test a fresh CARDEA_HOME outside the repository; without it (vitest started from inside
// apps/receptionist, or without the project config) there is no safe root, and a helper that fell back
// to the current directory would write operator files (keys, answers, an instance) into the checkout
// where `git add -A` commits them (PANT-3004). So a missing root is an error, never a default.

/** The message of the refusal; it names the fix. */
export const TEST_HOME_UNSET =
  'CARDEA_HOME is not set, so this test helper has nowhere safe to write: run vitest from the repo root ' +
  'with the project config, or set CARDEA_HOME to a scratch dir outside the repo.';

/** CARDEA_HOME from `env`, or a thrown error when it is unset or blank. Never falls back to the current directory. */
export function testHomeRoot(env: NodeJS.ProcessEnv = process.env): string {
  const root = env.CARDEA_HOME;
  if (root === undefined || root.trim() === '') throw new Error(TEST_HOME_UNSET);
  return root;
}
