// What the CLI hands the operations layer and the `start` command: the instance and receptionist
// functions joined with the adapter services and the settings services (which check an adapter
// choice against the composition root's registry), and the function that starts the service.
import type { DoctorFinding } from '@cardea/conversation';
import { runDoctor } from '../core/doctor.js';
import { coreServices, isInitialised } from '../core/init.js';
import { createAdapterMechanism, type StartedService, startService } from '../core/main.js';
import { receptionistStatus } from '../core/status.js';
import { rotateOperatorToken } from '../core/token.js';
import type { HomePath } from '../home/resolve.js';
import type { OperationServices } from '../operations/types.js';
import { recordingDoctorFindings } from '../recording/reader.js';
import { createSettingsServices } from '../settings/service.js';

/** The services the CLI runs on; `env` is what `doctor` checks the listener settings against. */
export function cliServices(env: NodeJS.ProcessEnv = process.env): OperationServices {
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
  };
}

/** Starts the service on the listeners the environment names; the caller stops it with `close()`. */
export function cliStartService(env: NodeJS.ProcessEnv): (home: HomePath) => Promise<StartedService> {
  return (home) => startService({ home, env });
}
