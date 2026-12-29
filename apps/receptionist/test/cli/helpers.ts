// Runs the real `cardea` program in-process: the real operations registry and the real core services,
// with stdout, stderr and the exit code captured. The home is whatever `env.CARDEA_HOME` names.
import { vi } from 'vitest';
import { fixtureCleanup } from '../../../../test/support/fixture-cleanup.js';
import { createProgram } from '../../src/cli/program.js';
import { cliServices } from '../../src/cli/services.js';
import { type StartedService, startService } from '../../src/core/main.js';
import { createLogger } from '../../src/log/logger.js';
import type { CliRuntime } from '../../src/operations/commander.js';
import { operations } from '../../src/operations/index.js';

export interface CliRun {
  out: string;
  err: string;
  exitCode: number;
}

const started: StartedService[] = [];
fixtureCleanup(async () => {
  for (const service of started.splice(0)) await service.close();
});

/** The services `cardea start` started in the current test, oldest first; they are closed after it. */
export function startedServices(): readonly StartedService[] {
  return started;
}

/**
 * What cli/main.ts supplies as `startService`, without the signal handlers: the real composition
 * root on 127.0.0.1 and an ephemeral port, unless `env.CARDEA_PORT` names one. Its log goes nowhere.
 */
function startForTest(env: NodeJS.ProcessEnv): NonNullable<CliRuntime['startService']> {
  const logger = createLogger({ level: 'silent' });
  return async (home) => {
    const service = await startService(
      env.CARDEA_PORT === undefined
        ? { home, env, logger, config: { operator: { host: '127.0.0.1', port: 0 } } }
        : { home, env, logger },
    );
    started.push(service);
    return service;
  };
}

export async function cardea(env: NodeJS.ProcessEnv, ...argv: string[]): Promise<CliRun> {
  return cardeaWith({}, env, ...argv);
}

/** `cardea` with runtime fields of the test's own, such as `isTerminal` and `ask`. */
export async function cardeaWith(
  overrides: Pick<CliRuntime, 'isTerminal' | 'ask' | 'stopService'>,
  env: NodeJS.ProcessEnv,
  ...argv: string[]
): Promise<CliRun> {
  const out: string[] = [];
  const err: string[] = [];
  let exitCode = 0;
  const runtime: CliRuntime = {
    registry: operations,
    services: cliServices(env),
    env,
    startService: startForTest(env),
    ...overrides,
    stdout: (text) => out.push(text),
    stderr: (text) => err.push(text),
    setExitCode: (code) => {
      exitCode = code;
    },
  };
  // Anything written past the runtime (a stray console call or a logger) is captured too.
  const stdout = vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
    out.push(String(chunk));
    return true;
  });
  const stderr = vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
    err.push(String(chunk));
    return true;
  });
  try {
    await createProgram(runtime).parseAsync(argv, { from: 'user' });
  } finally {
    stdout.mockRestore();
    stderr.mockRestore();
  }
  return { out: out.join(''), err: err.join(''), exitCode };
}
