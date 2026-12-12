// The full set of functions the operations layer receives as `ctx.services` in the CLI:
// the instance and receptionist functions joined with the adapter services.
import { coreServices } from '../core/init.js';
import { createAdapterMechanism } from '../core/main.js';
import type { OperationServices } from '../operations/types.js';

export function cliServices(): OperationServices {
  return { ...coreServices, ...createAdapterMechanism().services };
}
