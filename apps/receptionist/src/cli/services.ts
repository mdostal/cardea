// What the CLI hands the operations layer and the `start` command: the instance and receptionist
// functions joined with the adapter and settings services, and the function that starts the service.
import { instanceServices, type StartedService, startService } from '../core/main.js';
import type { HomePath } from '../home/resolve.js';
import type { OperationServices } from '../operations/types.js';

/** The services the CLI runs on; `env` is what `doctor` checks the listener settings against. */
export function cliServices(env: NodeJS.ProcessEnv = process.env): OperationServices {
  return instanceServices(env);
}

/** Starts the service on the listeners the environment names; the caller stops it with `close()`. */
export function cliStartService(env: NodeJS.ProcessEnv): (home: HomePath) => Promise<StartedService> {
  return (home) => startService({ home, env });
}
