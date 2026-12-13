// What the CLI hands the operations layer and the `start` command: the instance and receptionist
// functions joined with the adapter services and the settings services (which check an adapter
// choice against the composition root's registry), and the function that starts the service.
import { coreServices } from '../core/init.js';
import { createAdapterMechanism, type StartedService, startService } from '../core/main.js';
import { receptionistStatus } from '../core/status.js';
import { rotateOperatorToken } from '../core/token.js';
import type { HomePath } from '../home/resolve.js';
import type { OperationServices } from '../operations/types.js';
import { createSettingsServices } from '../settings/service.js';

export function cliServices(): OperationServices {
  const mechanism = createAdapterMechanism();
  const { showSettings, setSetting, setAdapter, showInstallSettings, setInstallSetting } = createSettingsServices({
    registry: mechanism.registry,
  });
  return {
    ...coreServices,
    receptionistStatus,
    rotateOperatorToken,
    ...mechanism.services,
    showSettings,
    setSetting,
    setAdapter,
    showInstallSettings,
    setInstallSetting,
  };
}

/** Starts the service on the listeners the environment names; the caller stops it with `close()`. */
export function cliStartService(env: NodeJS.ProcessEnv): (home: HomePath) => Promise<StartedService> {
  return (home) => startService({ home, env });
}
