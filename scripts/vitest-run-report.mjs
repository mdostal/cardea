// A vitest reporter that writes a small JSON report of the run for scripts/test-rerun-crashed.mjs:
// the state of each test module, its failed tests, and the run's unhandled errors (message and cause).
// It writes to the file named by CARDEA_TEST_RUN_REPORT and does nothing when that is unset.
// It prints nothing; the default reporter still prints the run.
import { writeFileSync } from 'node:fs';

/** @param {unknown} error */
function errorText(error) {
  if (error && typeof error === 'object' && 'message' in error) return String(error.message);
  return String(error);
}

export default class RunReportReporter {
  /**
   * @param {ReadonlyArray<import('vitest/node').TestModule>} testModules
   * @param {ReadonlyArray<unknown>} unhandledErrors
   * @param {string} reason
   */
  onTestRunEnd(testModules, unhandledErrors, reason) {
    const file = process.env.CARDEA_TEST_RUN_REPORT;
    if (!file) return;
    const modules = testModules.map((module) => ({
      file: module.moduleId,
      state: module.state(),
      failedTests: [...module.children.allTests()]
        .filter((test) => test.result().state === 'failed')
        .map((test) => test.fullName),
      errors: module.errors().map(errorText),
    }));
    const errors = unhandledErrors.map((error) => ({
      message: errorText(error),
      cause:
        error && typeof error === 'object' && 'cause' in error && error.cause != null ? errorText(error.cause) : null,
    }));
    writeFileSync(file, JSON.stringify({ reason, modules, errors }));
  }
}
