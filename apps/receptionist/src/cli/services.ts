// What the CLI hands the operations layer and the `start` command: the full set of functions behind
// `ctx.services` (the registry functions, the setup wizard's `init` and `receptionist add`, the
// adapter services and the settings services, all over the composition root's one adapter registry),
// the terminal front end of setup, which asks a person through cli/prompt.ts, and the function that
// starts the service.
import type { DoctorFinding } from '@cardea/conversation';
import { runDoctor } from '../core/doctor.js';
import { coreServices, isInitialised } from '../core/init.js';
import { createAdapterMechanism, type StartedService, startService } from '../core/main.js';
import { receptionistStatus } from '../core/status.js';
import { rotateOperatorToken } from '../core/token.js';
import type { HomePath } from '../home/resolve.js';
import type { CliRuntime } from '../operations/commander.js';
import type { OperationServices } from '../operations/types.js';
import { recordingDoctorFindings } from '../recording/reader.js';
import { createSettingsServices } from '../settings/service.js';
import { collectAnswers, createSetupServices } from '../wizard/setup.js';
import { createPrompter } from './prompt.js';

export interface CliWiring {
  services: OperationServices;
  /** Asks a person, on the process's terminal, for the setup answers the flags left out. */
  collect: NonNullable<CliRuntime['collect']>;
}

/** The services the CLI runs on and the setup front end; `env` is what `doctor` checks the listener settings against. */
export function cliWiring(env: NodeJS.ProcessEnv = process.env): CliWiring {
  const mechanism = createAdapterMechanism();
  const { showSettings, setSetting, setAdapter, showInstallSettings, setInstallSetting } = createSettingsServices({
    registry: mechanism.registry,
  });
  return {
    services: {
      ...coreServices,
      receptionistStatus,
      rotateOperatorToken,
      ...createSetupServices({ registry: mechanism.registry, open: mechanism.open }),
      ...mechanism.services,
      showSettings,
      setSetting,
      setAdapter,
      showInstallSettings,
      setInstallSetting,
      async doctor(home: HomePath): Promise<DoctorFinding[]> {
        const findings = await runDoctor({ home, env });
        // An uninitialised home has no receptionists; the instance checks already say to run init.
        if (!isInitialised(home)) return findings;
        try {
          const adapters = await mechanism.doctor(home);
          for (const { receptionist, adapter, level, message, fix } of adapters) {
            // Most adapter messages already start with the adapter id; name it once.
            const text = message.startsWith(`${adapter}:`)
              ? `${receptionist} ${message}`
              : `${receptionist} ${adapter}: ${message}`;
            findings.push(fix === undefined ? { level, message: text } : { level, message: text, fix });
          }
          // A receptionist that could take a call with its recording question unanswered is a failure.
          findings.push(...(await recordingDoctorFindings(home)));
        } catch (error) {
          findings.push({
            level: 'fail',
            message: `The adapter checks could not run: ${error instanceof Error ? error.message : String(error)}`,
            fix: 'Fix the cause named above and run cardea doctor again.',
          });
        }
        return findings;
      },
    },
    collect: (answers) => collectAnswers({ registry: mechanism.registry, prompter: createPrompter(), answers }),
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
