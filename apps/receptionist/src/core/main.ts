import type { AddressInfo } from 'node:net';
import {
  type AdapterDescriptor,
  createRegistry,
  createResolver,
  type DoctorFinding,
  type Registry,
} from '@cardea/conversation';
import type { FastifyInstance } from 'fastify';
import { ADAPTERS } from '../adapters/index.js';
import { CAPABILITY_IDS } from '../capabilities.js';
import { createEventStream } from '../control/events-stream/index.js';
import { createOperatorUi } from '../control/ui/mount.js';
import { type ConversationEventBus, createEventBus } from '../events/bus.js';
import { createLiveJournal, LIVE_JOURNAL_DEFAULTS, type LiveJournal } from '../events/journal.js';
import { createTokenReader, secretsPath } from '../home/token.js';
import { type Listeners, startListeners } from '../http/listeners.js';
import { createPublicServer } from '../http/public.js';
import type { InstallAuditKind } from '../log/audit.js';
import { createLogger, type Logger } from '../log/logger.js';
import { operations } from '../operations/index.js';
import type {
  AdapterServices,
  OperationServices,
  ReceptionistStatus,
  UiAuditKind,
  WizardServices,
} from '../operations/types.js';
import { createRouteBindings } from '../public/binding.js';
import { createMount, type MountDeps, type RoutedAdapter } from '../public/mount.js';
import { recordingDoctorFindings } from '../recording/reader.js';
import { createSettingsServices } from '../settings/service.js';
import { type HomePath, parseSlug } from '../store/slug.js';
import { openSystemStore, type SystemStore } from '../store/system-store.js';
import { createSetupServices } from '../wizard/setup.js';
import {
  type AdapterCoreOptions,
  type ChooseAdapter,
  chooseAdapter,
  createAdapterServices,
  type HomeRuntime,
  homeAdapterFindings,
  openHomeAccess,
  secretHeld,
  withFixedSecrets,
} from './adapters.js';
import { type AdapterFinding, runDoctor } from './doctor.js';
import { coreServices, createCallRecordsService, isInitialised, notInitialised } from './init.js';
import { type ListenConfig, resolveListenConfig } from './listen-config.js';
import { runStartHooks, type StartHook, startHooks } from './start-hooks.js';
import { receptionistStatus } from './status.js';
import { rotateOperatorToken } from './token.js';

type Env = Record<string, string | undefined>;

export interface StartServiceOptions {
  /** The instance home; it must already hold an instance (`cardea init`). */
  home: HomePath;
  /** Where `CARDEA_HOST`, `CARDEA_PORT`, `CARDEA_PUBLIC_PORT` and `CARDEA_PUBLIC_HOST` are read from. */
  env?: Env;
  logger?: Logger;
  /** Test seam: listen here instead of where the environment says (port 0 is an ephemeral port). */
  config?: ListenConfig;
  /** Test seam: serve the operator UI from this directory instead of `apps/operator-ui/dist`. */
  uiDist?: string;
  /** Test seam: the adapter mechanism to read route templates from and resolve handlers with. */
  mechanism?: AdapterMechanism;
  /** Test seam: the start hooks to run instead of the static `startHooks` list. */
  hooks?: readonly StartHook[];
}

/** The running service: where it listens, what it loaded, and how to stop it. */
export interface StartedService {
  /** The address of the operator listener, as bound. */
  readonly operatorUrl: string;
  /** The address of the public listener; absent while it is off. */
  readonly publicUrl?: string;
  /** Every receptionist as it loaded at startup: ready, or blocked with the reason. */
  readonly receptionists: readonly ReceptionistStatus[];
  readonly listeners: Listeners;
  /** The process's conversation event bus and live journal; the event stream follows them. */
  readonly events: { readonly bus: ConversationEventBus; readonly journal: LiveJournal };
  close(): Promise<void>;
}

function urlOf(server: FastifyInstance): string {
  const { address, port, family } = server.server.address() as AddressInfo;
  return `http://${family === 'IPv6' ? `[${address}]` : address}:${port}`;
}

/** A bind that failed because the port is taken, as a message that names the fix; anything else unchanged. */
function bindError(error: unknown): unknown {
  const { code, address, port } = error as { code?: unknown; address?: unknown; port?: unknown };
  if (code !== 'EADDRINUSE') return error;
  return new Error(
    `Cardea did not start: port ${String(port)} on ${String(address)} is already in use (EADDRINUSE). ` +
      'Stop the service that holds it, or set CARDEA_PORT (CARDEA_PUBLIC_PORT for the public listener) to a free port.',
    { cause: error },
  );
}

/** Writes an install-level `system_audit` row of `kind`. */
async function recordAudit(home: HomePath, kind: InstallAuditKind): Promise<void> {
  const registry = await openSystemStore(home);
  try {
    await registry.recordInstallAudit(kind);
  } finally {
    await registry.close();
  }
}

/** Writes the `system_audit` row of a browser-session change (ui-auth-session). */
export function recordUiAudit(home: HomePath, kind: UiAuditKind): Promise<void> {
  return recordAudit(home, kind);
}

/**
 * Every core function the operations layer calls, for the CLI and the running service alike; `env` is
 * what `doctor` checks the listener settings against. `startService` passes its own adapter mechanism.
 */
export function instanceServices(
  env: NodeJS.ProcessEnv,
  mechanism: AdapterMechanism = createAdapterMechanism(),
): OperationServices {
  // The settings services check an adapter choice against this mechanism's registry.
  const { showSettings, setSetting, setAdapter, showInstallSettings, setInstallSetting } = createSettingsServices({
    registry: mechanism.registry,
  });
  return {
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
    recordUiAudit,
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

/**
 * A public server over one mount, not yet listening: the same server and the same mount
 * `startService` uses, for a caller that holds its own binding and instance (the development phone
 * launcher). It lives here because the composition root is the only module that builds the mount.
 */
export function mountedPublicServer(deps: MountDeps): FastifyInstance {
  return createPublicServer({ mount: createMount(deps) });
}

/** Every registered adapter that declares at least one route, as the public mount reads it. */
export function routedAdapters(registry: Registry): RoutedAdapter[] {
  return registry.capabilities.flatMap((capability) =>
    registry
      .byCapability(capability)
      .filter((adapter) => (adapter.routes?.length ?? 0) > 0)
      .map((adapter) => ({ adapterId: adapter.id, capability, routes: adapter.routes ?? [] })),
  );
}

/**
 * The composition root of the service. It refuses a home that holds no instance, loads every
 * receptionist (one that cannot open is reported as blocked and the rest still start), starts the
 * listeners and then the start hooks. Trust rules: the operator listener binds loopback unless
 * `CARDEA_HOST` says otherwise; the public listener is off unless `CARDEA_PUBLIC_PORT` is set and
 * at least one registered adapter declares routes, and turning it on is written to `system_audit`
 * before any socket opens; the operator token reaches the listener only through the token reader,
 * which reads the secrets file on demand; the status route gets the receptionists through a
 * function that reads the registry on every request; and this is the only place that hands `mount`
 * to the public server. The mount gets the route templates, a binding lookup and a function that
 * asks the resolver on every request; it never gets the registry, the resolver or a store.
 */
export async function startService(opts: StartServiceOptions): Promise<StartedService> {
  const { home } = opts;
  if (!isInitialised(home)) throw new Error(notInitialised(home));
  const env = opts.env ?? process.env;
  const requested = opts.config ?? resolveListenConfig(env);
  const logger = opts.logger ?? createLogger();
  const mechanism = opts.mechanism ?? createAdapterMechanism({ env, logger });

  // The public listener serves adapter routes and nothing else, so without one it stays off.
  const routed = routedAdapters(mechanism.registry);
  let config = requested;
  if (requested.public !== undefined && routed.length === 0) {
    logger.info('public listener not started: no adapter declares routes');
    config = { operator: requested.operator };
  } else if (requested.public === undefined && routed.length > 0) {
    logger.warn('adapters declare public routes but CARDEA_PUBLIC_PORT is not set: the public listener is off');
  }

  const receptionists = await receptionistStatus(home);
  // One adapter mechanism for the process: the public mount and the operations the UI calls share it.
  const services = instanceServices(env, mechanism);

  // The event stream (ui-sse-stream) follows this process's bus: live sessions from the journal,
  // finished calls from the receptionist's own file. It is mounted on the operator listener only.
  const clock = { now: () => Date.now() };
  const bus = createEventBus({ clock });
  const journal = createLiveJournal(bus, { ...LIVE_JOURNAL_DEFAULTS, clock });
  const records = createCallRecordsService();
  const streams = createEventStream({
    bus,
    journal,
    store: {
      async listEvents(scopeId, sessionId, afterSeq, limit) {
        const slug = parseSlug(scopeId);
        if (!slug.ok) return undefined;
        return (await records.callRecords(home, slug.slug)).listEvents(sessionId, afterSeq, limit);
      },
    },
  });

  let runtime: HomeRuntime | undefined;
  let bindingStore: SystemStore | undefined;
  const closePublicSide = async (): Promise<void> => {
    await runtime?.close();
    await bindingStore?.close();
  };

  let listeners: Listeners;
  let stopHooks: () => Promise<void>;
  let closing: Promise<void> | undefined;
  try {
    let mount: ((app: FastifyInstance) => void) | undefined;
    if (config.public !== undefined) {
      const open = mechanism.open(home);
      runtime = open;
      bindingStore = await openSystemStore(home);
      const bindings = createRouteBindings(bindingStore);
      mount = createMount({
        adapters: routed,
        resolveBinding: (routeId) => bindings.resolveBinding(routeId),
        // Asked on every request and never kept, so a settings revision serves the next request.
        resolve: (scopeId, capability) => open.resolver.get(scopeId, capability),
        onFault: ({ stage, adapterId, error }) => logger.warn({ err: error, stage, adapterId }, 'public route failed'),
      });
    }
    try {
      listeners = await startListeners({
        config,
        readToken: createTokenReader(secretsPath(home)),
        listReceptionists: () => receptionistStatus(home),
        audit: ({ kind }) => recordAudit(home, kind),
        log: logger,
        // The operator UI and its pairing exchange, on the operator listener only (ui-auth-session).
        ui: createOperatorUi({
          home,
          env,
          bindHost: config.operator.host,
          registry: operations,
          services,
          audit: (kind) => recordUiAudit(home, kind),
          ...(opts.uiDist === undefined ? {} : { dist: opts.uiDist }),
        }),
        events: streams,
        ...(mount === undefined ? {} : { mount }),
      });
    } catch (error) {
      throw bindError(error);
    }
    try {
      stopHooks = await runStartHooks(
        opts.hooks ?? startHooks,
        {
          home,
          env,
          log: logger,
          operatorUrl: urlOf(listeners.operator),
          ...(listeners.public === undefined ? {} : { publicUrl: urlOf(listeners.public) }),
          ...(bindingStore === undefined ? {} : { bindings: createRouteBindings(bindingStore) }),
        },
        (name, error) => logger.warn({ err: error, hook: name }, 'start hook failed to stop'),
      );
    } catch (error) {
      await Promise.allSettled([listeners.operator.close(), listeners.public?.close()]);
      throw error;
    }
  } catch (error) {
    streams.dispose();
    journal.close();
    await closePublicSide().catch(() => undefined);
    throw error;
  }

  return {
    operatorUrl: urlOf(listeners.operator),
    ...(listeners.public === undefined ? {} : { publicUrl: urlOf(listeners.public) }),
    receptionists,
    listeners,
    events: { bus, journal },
    // Streams end first so no client holds a listener open, then hooks, newest first, then the listeners, then what the public side held open. A second call waits for the first.
    close() {
      closing ??= (async () => {
        streams.dispose();
        await stopHooks();
        await Promise.all([listeners.operator.close(), listeners.public?.close()]);
        await closePublicSide();
        journal.close();
      })();
      return closing;
    },
  };
}

export interface AdapterMechanismOptions {
  /** The process environment; secrets and nothing else are read from it. */
  env?: Env;
  /** Where a failed audit write is reported. Without it the failure is dropped. */
  logger?: Logger;
  /** Test seams. Production uses the eleven capability ids, the static adapter list and this version's choice. */
  capabilities?: readonly string[];
  adapters?: readonly AdapterDescriptor<string>[];
  choose?: ChooseAdapter;
}

/** The adapter mechanism of one process: one registry, and one resolver per opened home. */
export interface AdapterMechanism {
  readonly registry: Registry;
  /** The functions behind the `adapters` operations; merge them into the operation services. */
  readonly services: AdapterServices & { wizard: WizardServices };
  /** Opens a home with its own resolver. The caller closes it. */
  open(home: HomePath): HomeRuntime;
  /** The adapter findings and install-default notes of every receptionist, for `doctor`. */
  doctor(home: HomePath): Promise<AdapterFinding[]>;
}

/**
 * Builds the registry from the static adapter list and, per home, the resolver. This is the only
 * place either is built (B4.12). `secrets` always resolves to `secrets.local`, whatever `choose`
 * says (B4.16), and every selection the resolver reports becomes an `adapter_selected` audit row.
 */
export function createAdapterMechanism(opts: AdapterMechanismOptions = {}): AdapterMechanism {
  const env = opts.env ?? process.env;
  const registry = createRegistry({
    capabilities: opts.capabilities ?? CAPABILITY_IDS,
    adapters: opts.adapters ?? ADAPTERS,
  });
  const choose = withFixedSecrets(opts.choose ?? chooseAdapter);

  const open = (home: HomePath): HomeRuntime => {
    const access = openHomeAccess({ home, env, ...(opts.logger ? { logger: opts.logger } : {}) });
    const resolver = createResolver({
      registry,
      choose,
      scopeFor: (scopeId, adapter) => access.scopeFor(scopeId, adapter),
      onSelect: (scopeId, capability, sessionId, adapterId) =>
        access.onSelect(scopeId, capability, sessionId, adapterId),
      onDisposeError: (adapterId, error) => opts.logger?.warn({ err: error, adapterId }, 'adapter dispose failed'),
    });
    return {
      access,
      resolver,
      async close() {
        await resolver.dispose();
        await access.close();
      },
    };
  };

  const core: AdapterCoreOptions = { registry, choose, open };
  const wizard: WizardServices = { registry, secretPresent: (home, key) => secretHeld(home, env, key) };
  return {
    registry,
    services: { ...createAdapterServices(core), wizard },
    open,
    doctor: (home) => homeAdapterFindings(core, home),
  };
}
