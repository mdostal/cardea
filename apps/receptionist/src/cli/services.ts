// What the CLI hands the operations layer: the full set of functions behind `ctx.services` (the
// registry functions, the setup wizard's `init` and `receptionist add`, the adapter services and the
// settings services, all over the composition root's one adapter registry) and the terminal front
// end of setup, which asks a person through cli/prompt.ts.
import { coreServices } from '../core/init.js';
import { createAdapterMechanism } from '../core/main.js';
import type { CliRuntime } from '../operations/commander.js';
import type { OperationServices } from '../operations/types.js';
import { createSettingsServices } from '../settings/service.js';
import { collectAnswers, createSetupServices } from '../wizard/setup.js';
import { createPrompter } from './prompt.js';

export interface CliWiring {
  services: OperationServices;
  /** Asks a person, on the process's terminal, for the setup answers the flags left out. */
  collect: NonNullable<CliRuntime['collect']>;
}

export function cliWiring(): CliWiring {
  const mechanism = createAdapterMechanism();
  const { showSettings, setSetting, setAdapter, showInstallSettings, setInstallSetting } = createSettingsServices({
    registry: mechanism.registry,
  });
  return {
    services: {
      ...coreServices,
      ...createSetupServices({ registry: mechanism.registry, open: mechanism.open }),
      ...mechanism.services,
      showSettings,
      setSetting,
      setAdapter,
      showInstallSettings,
      setInstallSetting,
    },
    collect: (answers) => collectAnswers({ registry: mechanism.registry, prompter: createPrompter(), answers }),
  };
}

/** The services alone, for callers with no terminal. */
export function cliServices(): OperationServices {
  return cliWiring().services;
}
