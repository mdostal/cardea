// What the CLI hands the operations layer and the `start` command: the full set of functions behind
// `ctx.services` (the registry functions, the setup wizard's `init` and `receptionist add`, the
// adapter services and the settings services, all over the composition root's one adapter registry),
// the terminal front end of setup, which asks a person through cli/prompt.ts, and the function that
// starts the service.
import type { AdapterDescriptor, DoctorFinding, Registry } from '@cardea/conversation';
import { printingOutcomeSink } from '../channels/console/render.js';
import { runDoctor } from '../core/doctor.js';
import { coreServices, isInitialised } from '../core/init.js';
import type { ListenConfig } from '../core/listen-config.js';
import { createAdapterMechanism, type StartedService, startService } from '../core/main.js';
import {
  openReceptionistRuntime,
  type ReceptionistRuntime,
  type StoredSettingsAccess,
} from '../core/receptionist-runtime.js';
import type { StartHook } from '../core/start-hooks.js';
import { receptionistStatus } from '../core/status.js';
import { rotateOperatorToken } from '../core/token.js';
import type { HomePath } from '../home/resolve.js';
import { createLogger, type Logger } from '../log/logger.js';
import type { CliRuntime } from '../operations/commander.js';
import type { OperationServices } from '../operations/types.js';
import { createPhoneSetup } from '../phone/setup.js';
import { phoneDoctorFindings } from '../phone/setup-state.js';
import { recordingDoctorFindings } from '../recording/reader.js';
import type { ScreeningSettingsDocument } from '../screening/index.js';
import { createSettingsChooser, createSettingsServices, readSettings } from '../settings/service.js';
import { readTunnelStatus } from '../tunnel/status.js';
import { collectAnswers, createSetupServices } from '../wizard/setup.js';
import { createPrompter } from './prompt.js';

/**
 * Stored settings as the composition root reads them: each receptionist's adapter choice and its
 * settings document, from its own file. This is the one place core is given the settings model.
 */
export const storedSettings: StoredSettingsAccess = {
  chooser(home) {
    const chooser = createSettingsChooser(home);
    return { choose: (scopeId, capability) => chooser.choose(scopeId, capability), close: () => chooser.close() };
  },
  document: async (store) => (await readSettings(store)).document as unknown as ScreeningSettingsDocument,
};

/** Test seams of the wiring; production passes none. */
export interface CliSeams {
  /** The adapter list to build the registry from, in place of this build's. */
  adapters?: readonly AdapterDescriptor<string>[];
  /** The start hooks to run, in place of this build's. */
  hooks?: readonly StartHook[];
  /** Where to listen, in place of what the environment says. */
  listen?: ListenConfig;
  logger?: Logger;
}

const mechanismFor = (env: NodeJS.ProcessEnv, seams: CliSeams, logger?: Logger) =>
  createAdapterMechanism({
    env,
    stored: storedSettings,
    ...(seams.adapters ? { adapters: seams.adapters } : {}),
    ...(logger ? { logger } : {}),
  });

export interface CliWiring {
  services: OperationServices;
  /** The adapter registry the services were built over. */
  registry: Registry;
  /** Asks a person, on the process's terminal, for the setup answers the flags left out. */
  collect: NonNullable<CliRuntime['collect']>;
}

/** The services the CLI runs on and the setup front end; `env` is what `doctor` checks the listener settings against. */
export function cliWiring(env: NodeJS.ProcessEnv = process.env, seams: CliSeams = {}): CliWiring {
  const mechanism = mechanismFor(env, seams);
  const { showSettings, setSetting, setAdapter, showInstallSettings, setInstallSetting } = createSettingsServices({
    registry: mechanism.registry,
  });
  // The phone path's staged effects: the number found or bought is written into the receptionist's
  // own adapter settings, through the same audited change every other settings change takes.
  const phone = createPhoneSetup({
    open: mechanism.open,
    async patchAdapter(home, { slug, capability, patch }, by) {
      const chooser = storedSettings.chooser(home);
      let current: Awaited<ReturnType<typeof chooser.choose>>;
      try {
        current = await chooser.choose(slug, capability);
      } finally {
        await chooser.close();
      }
      if (current === null || current === undefined) {
        throw new Error(`${slug} has no ${capability} adapter to store this in.`);
      }
      const settings = { ...((current.settings ?? {}) as Record<string, unknown>), ...patch };
      const result = await setAdapter(home, { slug, capability, adapter: current.adapterId, settings }, by);
      if (!result.ok) throw new Error(result.reason);
    },
  });
  return {
    services: {
      ...coreServices,
      receptionistStatus,
      rotateOperatorToken,
      ...createSetupServices({ registry: mechanism.registry, open: mechanism.open, phone }),
      async finishPhoneSetup(home, slug, by) {
        const outcome = await phone.finish(home, slug, by);
        if (outcome.state === 'none') return { ok: false, reason: outcome.lines.join(' ') };
        return {
          ok: true,
          receptionist: slug,
          state: outcome.state,
          lines:
            outcome.state === 'pending'
              ? [...outcome.lines, `phone: pending (${outcome.reason ?? 'not finished'}).`]
              : outcome.lines,
        };
      },
      phoneNumbers: {
        search: (home, slug, query) => phone.search(home, slug, query),
        buy: (home, slug, wanted, by) => phone.buy(home, slug, wanted, by),
        bind: (home, slug) => phone.bind(home, slug),
      },
      tunnelStatus: readTunnelStatus,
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
          // A phone path whose number was never found, bought or bound cannot take a call.
          findings.push(...(await phoneDoctorFindings(home)));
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
    registry: mechanism.registry,
    collect: (answers) => collectAnswers({ registry: mechanism.registry, prompter: createPrompter(), answers }),
  };
}

/** The services alone, for callers with no terminal. */
export function cliServices(env: NodeJS.ProcessEnv = process.env): OperationServices {
  return cliWiring(env).services;
}

/**
 * Starts the service on the listeners the environment names, with every receptionist's adapters
 * taken from its stored settings; the caller stops it with `close()`.
 */
export function cliStartService(
  env: NodeJS.ProcessEnv,
  seams: CliSeams = {},
): (home: HomePath) => Promise<StartedService> {
  return (home) => {
    const logger = seams.logger ?? createLogger();
    return startService({
      home,
      env,
      logger,
      mechanism: mechanismFor(env, seams, logger),
      ...(seams.hooks ? { hooks: seams.hooks } : {}),
      ...(seams.listen ? { config: seams.listen } : {}),
    });
  };
}

/** The channel and runtime a terminal conversation is recorded under. */
const CONSOLE_PATH = { channelId: 'channel.console', runtimeId: 'console', runtimeAudioRecording: false } as const;

/**
 * Opens one stored receptionist for `cardea talk`: its model, rules, memory and recording choice
 * from its settings, its finished conversation stored in its own file and printed to the terminal.
 */
export function cliOpenTalk(env: NodeJS.ProcessEnv, seams: CliSeams = {}): NonNullable<CliRuntime['openTalk']> {
  return async (home, { slug, llm, limits, write }) => {
    if (!isInitialised(home)) {
      throw new Error(`There is no Cardea instance at ${home}; run cardea init, or pass --config <file>.`);
    }
    const mechanism = mechanismFor(env, seams);
    const runtime = mechanism.open(home);
    try {
      const row = await runtime.access.receptionist(slug);
      if (row === undefined) throw new Error(`No receptionist ${slug}; run cardea receptionist list.`);
      if (row.state !== 'ready') throw new Error(`${slug} is ${row.state}; run cardea doctor.`);
      const labels = new Map<string, string>();
      let opened: ReceptionistRuntime | undefined;
      opened = await openReceptionistRuntime({
        home,
        slug,
        runtime,
        registry: mechanism.registry,
        settings: storedSettings,
        path: CONSOLE_PATH,
        limits,
        ...(llm === undefined ? {} : { llm }),
        alsoRecord: printingOutcomeSink(
          write,
          (id) => labels.get(id),
          (text) => opened?.withholds(text) ?? false,
        ),
      });
      const receptionist = opened;
      try {
        for (const target of (await receptionist.screening()).forwardTargets) labels.set(target.id, target.label);
      } catch (error) {
        await receptionist.close();
        throw error;
      }
      return {
        host: receptionist.host,
        salt: receptionist.salt,
        async close() {
          await receptionist.close();
          await runtime.close();
        },
      };
    } catch (error) {
      await runtime.close().catch(() => undefined);
      throw error;
    }
  };
}
