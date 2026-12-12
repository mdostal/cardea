// The full set of functions the operations layer receives as `ctx.services` in the CLI:
// the instance and receptionist functions joined with the adapter services and the settings
// services, which check an adapter choice against the composition root's registry.
import { coreServices } from '../core/init.js';
import { createAdapterMechanism } from '../core/main.js';
import type { OperationServices } from '../operations/types.js';
import { createSettingsServices } from '../settings/service.js';

export function cliServices(): OperationServices {
  const mechanism = createAdapterMechanism();
  const { showSettings, setSetting, setAdapter, showInstallSettings, setInstallSetting } = createSettingsServices({
    registry: mechanism.registry,
  });
  return {
    ...coreServices,
    ...mechanism.services,
    showSettings,
    setSetting,
    setAdapter,
    showInstallSettings,
    setInstallSetting,
  };
}
