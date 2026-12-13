// What the CLI hands the operations layer and the `start` command: the instance and receptionist
// functions joined with the setup wizard's `init` and `receptionist add`, the adapter services and the
// settings services (all built by the composition root over one adapter registry), the terminal front
// end of setup, which asks a person through cli/prompt.ts, and the function that starts the service.
import { createAdapterMechanism, instanceServices, type StartedService, startService } from '../core/main.js';
import type { HomePath } from '../home/resolve.js';
import type { CliRuntime } from '../operations/commander.js';
import type { OperationServices } from '../operations/types.js';
import { collectAnswers } from '../wizard/setup.js';
import { createPrompter } from './prompt.js';

export interface CliWiring {
  services: OperationServices;
  /** Asks a person, on the process's terminal, for the setup answers the flags left out. */
  collect: NonNullable<CliRuntime['collect']>;
}

/** The services the CLI runs on and the setup front end; `env` is what `doctor` checks the listener settings against. */
export function cliWiring(env: NodeJS.ProcessEnv = process.env): CliWiring {
  const mechanism = createAdapterMechanism();
  return {
    services: instanceServices(env, mechanism),
    collect: (answers, scope) =>
      collectAnswers({
        registry: mechanism.registry,
        prompter: createPrompter(),
        answers,
        ...(scope ? { scope } : {}),
      }),
  };
}

/** The services alone, for callers with no terminal. */
export function cliServices(env: NodeJS.ProcessEnv = process.env): OperationServices {
  return cliWiring(env).services;
}

/** Starts the service on the listeners the environment names; the caller stops it with `close()`. */
export function cliStartService(env: NodeJS.ProcessEnv): (home: HomePath) => Promise<StartedService> {
  return (home) => startService({ home, env });
}
