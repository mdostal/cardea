// What the CLI hands the operations layer and the `start` command: the instance and receptionist
// functions joined with the adapter services, and the function that starts the service.
import { coreServices } from '../core/init.js';
import { createAdapterMechanism, recordUiAudit, type StartedService, startService } from '../core/main.js';
import { receptionistStatus } from '../core/status.js';
import { rotateOperatorToken } from '../core/token.js';
import type { HomePath } from '../home/resolve.js';
import type { OperationServices } from '../operations/types.js';

export function cliServices(): OperationServices {
  return {
    ...coreServices,
    receptionistStatus,
    rotateOperatorToken,
    ...createAdapterMechanism().services,
    recordUiAudit,
  };
}

/** Starts the service on the listeners the environment names; the caller stops it with `close()`. */
export function cliStartService(env: NodeJS.ProcessEnv): (home: HomePath) => Promise<StartedService> {
  return (home) => startService({ home, env });
}
