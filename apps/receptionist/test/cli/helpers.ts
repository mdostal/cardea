// Runs the real `cardea` program in-process: the real operations registry and the real core services,
// with stdout, stderr and the exit code captured. The home is whatever `env.CARDEA_HOME` names.
import { vi } from 'vitest';
import { createProgram } from '../../src/cli/program.js';
import { cliServices } from '../../src/cli/services.js';
import type { CliRuntime } from '../../src/operations/commander.js';
import { operations } from '../../src/operations/index.js';

export interface CliRun {
  out: string;
  err: string;
  exitCode: number;
}

export async function cardea(env: NodeJS.ProcessEnv, ...argv: string[]): Promise<CliRun> {
  const out: string[] = [];
  const err: string[] = [];
  let exitCode = 0;
  const runtime: CliRuntime = {
    registry: operations,
    services: cliServices(),
    env,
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
