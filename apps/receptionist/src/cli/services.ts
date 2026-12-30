// What the CLI hands the operations layer and the `start` command: the instance and receptionist
// functions joined with the setup wizard's `init` and `receptionist add`, the adapter services and the
// settings services (all built by the composition root over one adapter registry), the terminal front
// end of setup, which asks a person through cli/prompt.ts, and the function that starts the service.
import { createWriteStream, constants as fsConstants } from 'node:fs';
import type { AdapterDescriptor, Registry } from '@cardea/conversation';
import { serveMemoryStdio } from '../adapters/memory/mcp/bundled-server.js';
import { mnemosyneSpacesHere } from '../adapters/memory/mnemosyne/index.js';
import { printingOutcomeSink } from '../channels/console/render.js';
import type { HomeRuntime } from '../core/adapters.js';
import { isInitialised } from '../core/init.js';
import type { ListenConfig } from '../core/listen-config.js';
import {
  type AdapterMechanismOptions,
  createAdapterMechanism,
  instanceServices,
  type StartedService,
  type StartServiceOptions,
  startService,
  type TalkVoiceSeam,
} from '../core/main.js';
import { modelFailureLine } from '../core/model-failures.js';
import {
  openReceptionistRuntime,
  type ReceptionistRuntime,
  type StoredSettingsAccess,
} from '../core/receptionist-runtime.js';
import type { MemoryProbe } from '../core/seat-memory.js';
import { withRunningService } from '../core/service-view.js';
import type { StartHook } from '../core/start-hooks.js';
import { createStoredTry, openTrialReceptionist } from '../core/stored-try.js';
import { openStoredVoice, type VoiceOptions } from '../core/stored-voice.js';
import { openNoFollow } from '../home/access.js';
import type { HomePath } from '../home/resolve.js';
import { createLogger, type Logger } from '../log/logger.js';
import type { JoinerKinds } from '../meetings/joiners.js';
import type { MeetingRunnerClock } from '../meetings/runner.js';
import type { CliRuntime, ServiceStartOptions } from '../operations/commander.js';
import type { OperationServices } from '../operations/types.js';
import type { ScreeningSettingsDocument } from '../settings/screening-source.js';
import { createSettingsChooser, readSettings } from '../settings/service.js';
import type { Fetcher } from '../tunnel/check.js';
import { homeProgress } from '../wizard/progress.js';
import { collectAnswers } from '../wizard/setup.js';
import { createPrompter } from './prompt.js';

/** Starts Cardea's bundled file-backed MCP memory server over stdio (M5-07). */
export async function cliStartMemoryServer(filePath?: string): Promise<void> {
  await serveMemoryStdio({ filePath });
}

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

/** Optional service wiring and test overrides. */
export interface CliSeams {
  loadMeetingSpeech?: AdapterMechanismOptions['loadMeetingSpeech'];
  /** The adapter list to build the registry from, in place of this build's. */
  adapters?: readonly AdapterDescriptor<string>[];
  /** Which of those adapters join meetings, in place of this build's list. */
  joinerKinds?: JoinerKinds;
  /** The start hooks to run, in place of this build's. */
  hooks?: readonly StartHook[];
  voice?: VoiceOptions;
  /** Where to listen, in place of what the environment says. */
  listen?: ListenConfig;
  logger?: Logger;
  /** The clock of the meetings, in place of this machine's. */
  meetingsClock?: MeetingRunnerClock;
  /** The memory of the machine, in place of this machine's. */
  memory?: MemoryProbe;
  /** How often the running service looks for a change of its text channels. */
  channelsPollMs?: number;
  /** How web pushes reach the push service, in place of the global fetch. */
  pushFetch?: typeof fetch;
  /** How setup checks typed keys with their provider, in place of the global fetch (PANT-3360). */
  keyCheckFetch?: typeof fetch;
  /** How a phone agent adapter reaches its provider, in place of the global fetch (PANT-3646). */
  phoneAgentFetch?: typeof fetch;
  /** How the page asks the public address whether it answers, in place of the network (PANT-4118). */
  addressFetch?: Fetcher;
  /** How the call screen's default lookup reads a homepage, in place of the network (s24-rehearsal). */
  lookupGet?: StartServiceOptions['lookupGet'];
  /** The Talk page's voice legs, in place of the local voice pair (PANT-3415). */
  talkVoice?: TalkVoiceSeam;
  talkGoogle?: StartServiceOptions['talkGoogle'];
}

const mechanismFor = (env: NodeJS.ProcessEnv, seams: CliSeams, logger?: Logger) =>
  createAdapterMechanism({
    env,
    stored: storedSettings,
    ...(seams.loadMeetingSpeech ? { loadMeetingSpeech: seams.loadMeetingSpeech } : {}),
    ...(seams.adapters ? { adapters: seams.adapters } : {}),
    ...(seams.joinerKinds ? { joinerKinds: seams.joinerKinds } : {}),
    ...(seams.phoneAgentFetch ? { phoneAgentFetch: seams.phoneAgentFetch } : {}),
    ...(seams.addressFetch ? { addressFetch: seams.addressFetch } : {}),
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
  return {
    services: withRunningService(instanceServices(env, mechanism)),
    registry: mechanism.registry,
    collect: (answers, scope, home) =>
      collectAnswers({
        registry: mechanism.registry,
        prompter: createPrompter(),
        answers,
        ...(scope ? { scope } : {}),
        mnemosyneSpaces: () => mnemosyneSpacesHere(env),
        // At a person's terminal the keys typed are checked with their provider, and the answers
        // are kept in the home so setup left part way picks up at the same step (PANT-3360).
        checkKeys: seams.keyCheckFetch ?? globalThis.fetch,
        ...(home ? { progress: homeProgress(home) } : {}),
      }),
  };
}

/**
 * The services of `cardea mcp` over stdio (PANT-3396): those of the CLI, and try-it conversations held by this
 * process, as `cardea try` holds them in a terminal. So an agent can hold a test talk before any service runs.
 * They read and write no memory and store nothing, so a service on the same home is not disturbed.
 */
export function cliMcpServices(
  home: HomePath,
  env: NodeJS.ProcessEnv,
  seams: CliSeams = {},
  warn: (line: string) => void = () => undefined,
): { services: OperationServices; close(): Promise<void> } {
  const mechanism = mechanismFor(env, seams);
  let runtime: HomeRuntime | undefined;
  const tryIt = createStoredTry({
    // Opened at the first conversation: until then the home may hold no instance.
    runtime: () => {
      runtime ??= mechanism.open(home);
      return runtime;
    },
    registry: mechanism.registry,
    settings: storedSettings,
    warn: (slug, _error, message) => warn(`${slug}: ${message}`),
  });
  return {
    services: { ...withRunningService(instanceServices(env, mechanism)), tryIt },
    async close() {
      await tryIt.dispose();
      await runtime?.close();
    },
  };
}

/** The services alone, for callers with no terminal. */
export function cliServices(env: NodeJS.ProcessEnv = process.env): OperationServices {
  return cliWiring(env).services;
}

/** An append-only private log file; a symlink in its place is refused. */
function privateLogStream(path: string): NodeJS.WritableStream {
  const fd = openNoFollow(path, fsConstants.O_WRONLY | fsConstants.O_APPEND | fsConstants.O_CREAT, 0o600);
  return createWriteStream('', { fd });
}

/**
 * Starts the service on the listeners the environment names, with every receptionist's adapters
 * taken from its stored settings; the caller stops it with `close()`.
 */
export function cliStartService(
  env: NodeJS.ProcessEnv,
  seams: CliSeams = {},
): (
  home: HomePath,
  opts?: ServiceStartOptions & Pick<StartServiceOptions, 'restartForUpdate'>,
) => Promise<StartedService> {
  return (home, opts) => {
    const logger =
      seams.logger ?? createLogger(opts?.logFile === undefined ? {} : { destination: privateLogStream(opts.logFile) });
    return startService({
      home,
      env,
      logger,
      mechanism: mechanismFor(env, seams, logger),
      ...(seams.voice ? { voice: seams.voice } : {}),
      ...(seams.hooks ? { hooks: seams.hooks } : {}),
      ...(seams.listen ? { config: seams.listen } : {}),
      ...(seams.meetingsClock ? { meetingsClock: seams.meetingsClock } : {}),
      ...(seams.memory ? { memory: seams.memory } : {}),
      ...(seams.channelsPollMs === undefined ? {} : { channelsPollMs: seams.channelsPollMs }),
      ...(seams.pushFetch ? { pushFetch: seams.pushFetch } : {}),
      ...(seams.keyCheckFetch ? { keyCheckFetch: seams.keyCheckFetch } : {}),
      ...(seams.lookupGet ? { lookupGet: seams.lookupGet } : {}),
      ...(seams.talkVoice ? { talkVoice: seams.talkVoice } : {}),
      ...(seams.talkGoogle ? { talkGoogle: seams.talkGoogle } : {}),
      ...(opts?.restartForUpdate ? { restartForUpdate: opts.restartForUpdate } : {}),
    });
  };
}

/** The channel and runtime a terminal conversation is recorded under. */
const CONSOLE_PATH = {
  audience: 'operator_only',
  channelId: 'channel.console',
  runtimeId: 'console',
  runtimeAudioRecording: false,
} as const;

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
      // The same cause is said once, not on every turn it spoils.
      let lastFailure: string | undefined;
      opened = await openReceptionistRuntime({
        home,
        slug,
        runtime,
        registry: mechanism.registry,
        settings: storedSettings,
        path: CONSOLE_PATH,
        limits,
        ...(llm === undefined ? {} : { llm }),
        modelFailed(error) {
          const line = modelFailureLine(slug, error);
          if (line !== lastFailure) write(line);
          lastFailure = line;
        },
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
        // A vouched session (PANT-3005) lets its card update finish before the process ends.
        settle: () => receptionist.settle(),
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

/**
 * Opens one stored receptionist for a try-it conversation (`cardea try <slug>`, PANT-3007): its stored rules, model
 * and knowledge with no memory, recording or stored outcome, and the persona being tried on top.
 */
export function cliOpenTry(env: NodeJS.ProcessEnv, seams: CliSeams = {}): NonNullable<CliRuntime['openTry']> {
  return async (home, { slug, llm, persona, write }) => {
    if (!isInitialised(home)) throw new Error(`There is no Cardea instance at ${home}; run cardea init.`);
    const mechanism = mechanismFor(env, seams);
    const runtime = mechanism.open(home);
    try {
      const row = await runtime.access.receptionist(slug);
      if (row === undefined) throw new Error(`No receptionist ${slug}; run cardea receptionist list.`);
      if (row.state !== 'ready') throw new Error(`${slug} is ${row.state}; run cardea doctor.`);
      let lastFailure: string | undefined;
      const opened = await openTrialReceptionist(
        {
          home,
          slug,
          runtime,
          registry: mechanism.registry,
          settings: storedSettings,
          ...(llm === undefined ? {} : { llm }),
          modelFailed(error) {
            const line = modelFailureLine(slug, error);
            if (line !== lastFailure) write(line);
            lastFailure = line;
          },
        },
        persona,
      );
      return { ...opened, close: () => opened.close().finally(() => runtime.close()) };
    } catch (error) {
      await runtime.close().catch(() => undefined);
      throw error;
    }
  };
}

export function cliOpenVoice(
  env: NodeJS.ProcessEnv,
  seams: CliSeams = {},
  trial?: boolean,
): NonNullable<CliRuntime['openVoice']> {
  return async (home, slug, signal) => {
    if (!isInitialised(home)) throw new Error('Run cardea setup to configure browser voice.');
    const mechanism = mechanismFor(env, seams);
    const runtime = mechanism.open(home);
    try {
      const desk = await openStoredVoice(
        { home, slug, runtime, registry: mechanism.registry, settings: storedSettings },
        signal,
        // A spoken try-it conversation (PANT-3007): the stored persona, with no memory and nothing stored.
        trial === true ? { persona: () => ({}) } : undefined,
      );
      if (!desk) throw new Error(`Set up browser voice for ${slug} in the setup wizard.`);
      return {
        ...desk,
        ...(seams.voice?.basePort ? { port: seams.voice.basePort } : {}),
        ...(seams.voice?.workerScript ? { workerScript: seams.voice.workerScript } : {}),
        close: () => desk.close().finally(() => runtime.close()),
      };
    } catch (error) {
      await runtime.close();
      throw error;
    }
  };
}
