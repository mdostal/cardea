import type { AddressInfo } from 'node:net';
import { type AdapterDescriptor, createRegistry, createResolver, type Registry } from '@cardea/conversation';
import type { FastifyInstance } from 'fastify';
import { phoneTwilioDescriptor } from '../adapters/channel/phone-twilio/descriptor.js';
import { ADAPTERS, phoneTwilioUnwired } from '../adapters/index.js';
import { CAPABILITY_IDS } from '../capabilities.js';
import { createEventStream } from '../control/events-stream/index.js';
import { type ConversationEventBus, createEventBus } from '../events/bus.js';
import { createLiveJournal, LIVE_JOURNAL_DEFAULTS, type LiveJournal } from '../events/journal.js';
import { createTokenReader, secretsPath } from '../home/token.js';
import { type Listeners, startListeners } from '../http/listeners.js';
import { createPublicServer } from '../http/public.js';
import { createLogger, type Logger } from '../log/logger.js';
import type { AdapterServices, ReceptionistStatus, WizardServices } from '../operations/types.js';
import { storedPhoneWiring } from '../phone/stored.js';
import { createRouteBindings } from '../public/binding.js';
import { createMount, type MountDeps, type RoutedAdapter } from '../public/mount.js';
import { type HomePath, parseSlug, type Slug } from '../store/slug.js';
import { openSystemStore, type SystemStore } from '../store/system-store.js';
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
import type { AdapterFinding } from './doctor.js';
import { createCallRecordsService, isInitialised, notInitialised } from './init.js';
import { type ListenConfig, resolveListenConfig, withDefaultPublicListener } from './listen-config.js';
import type { StoredSettingsAccess } from './receptionist-runtime.js';
import { runStartHooks, type StartHook, type StartHookContext, startHooks } from './start-hooks.js';
import { receptionistStatus } from './status.js';

type Env = Record<string, string | undefined>;

export interface StartServiceOptions {
  /** The instance home; it must already hold an instance (`cardea init`). */
  home: HomePath;
  /** Where `CARDEA_HOST`, `CARDEA_PORT`, `CARDEA_PUBLIC_PORT` and `CARDEA_PUBLIC_HOST` are read from. */
  env?: Env;
  logger?: Logger;
  /** Test seam: listen here instead of where the environment says (port 0 is an ephemeral port). */
  config?: ListenConfig;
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
  /** The slugs of the ready receptionists whose settings name an adapter with public routes (a phone channel). */
  readonly answering: readonly string[];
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

  const receptionists = await receptionistStatus(home);

  // The public listener serves adapter routes and nothing else, so without one it stays off. It
  // turns on by itself, on loopback, when a ready receptionist's settings name an adapter that
  // declares routes (a phone channel): the setup wizard chose that, so no variable has to be set.
  const routed = routedAdapters(mechanism.registry);
  let config = requested;
  if (requested.public !== undefined && routed.length === 0) {
    logger.info('public listener not started: no adapter declares routes');
    config = { operator: requested.operator };
  }
  const answering = routed.length === 0 ? [] : await usingRoutedAdapter(mechanism, home, receptionists, routed);
  if (requested.public === undefined && routed.length > 0) {
    if (answering.length > 0) {
      config = withDefaultPublicListener(requested, env);
    } else {
      logger.info('public listener not started: no receptionist uses an adapter that declares routes');
    }
  }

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
        audit: async ({ kind }) => {
          const registry = await openSystemStore(home);
          try {
            await registry.recordInstallAudit(kind);
          } finally {
            await registry.close();
          }
        },
        log: logger,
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
          ...(runtime === undefined ? {} : { runtime }),
          ...(bindingStore === undefined ? {} : { install: installSettingsOf(bindingStore) }),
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
    // Without the public listener nothing can reach a routed adapter.
    answering: listeners.public === undefined ? [] : answering,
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

/** True when a ready receptionist's settings name one of the adapters that declare routes. */
async function usingRoutedAdapter(
  mechanism: AdapterMechanism,
  home: HomePath,
  receptionists: readonly ReceptionistStatus[],
  routed: readonly RoutedAdapter[],
): Promise<string[]> {
  const open = mechanism.open(home);
  const slugs: string[] = [];
  try {
    for (const receptionist of receptionists) {
      if (receptionist.state !== 'ready') continue;
      for (const adapter of routed) {
        try {
          const choice = await open.choose(receptionist.slug as Slug, adapter.capability);
          if (choice?.adapterId === adapter.adapterId && !slugs.includes(receptionist.slug)) {
            slugs.push(receptionist.slug);
          }
        } catch {
          // Settings that cannot be read are the settings check's to report.
        }
      }
    }
    return slugs;
  } finally {
    await open.close();
  }
}

/** The install settings as a start hook reads and writes them: keys and values, each write audited without its value. */
function installSettingsOf(store: SystemStore): NonNullable<StartHookContext['install']> {
  return {
    read: () => store.installSettings(),
    async set(key, value) {
      await store.setInstallSetting(key, value, {});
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
  /**
   * Reads each receptionist's stored settings: its adapter choice then comes from its own settings
   * document, and its phone channel is wired to them. `cli/services.ts` supplies it. Without it the
   * choice is `choose` (this version's fixed one by default) and the phone channel is not wired.
   */
  stored?: StoredSettingsAccess;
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
  const stored = opts.stored;
  /** The home and the open runtime each scope was made for, so a wired adapter reads its own home. */
  const made = new WeakMap<object, { home: HomePath; runtime: HomeRuntime }>();
  const wiredPhone = phoneTwilioDescriptor(async (scope) => {
    const origin = made.get(scope);
    if (origin === undefined || stored === undefined) {
      throw new Error(
        `${phoneTwilioUnwired.id}: phone calls are answered by the running service; start it with cardea start.`,
      );
    }
    return storedPhoneWiring({
      home: origin.home,
      slug: scope.id as Slug,
      runtime: origin.runtime,
      registry,
      settings: stored,
      ...(opts.logger ? { log: opts.logger } : {}),
    });
  });
  const registry: Registry = createRegistry({
    capabilities: opts.capabilities ?? CAPABILITY_IDS,
    // The list holds the phone channel without wiring; with stored settings to read, it is wired here.
    adapters: (opts.adapters ?? ADAPTERS).map((adapter) =>
      stored !== undefined && adapter === phoneTwilioUnwired ? wiredPhone : adapter,
    ),
  });
  const fixed = withFixedSecrets(opts.choose ?? chooseAdapter);

  const open = (home: HomePath): HomeRuntime => {
    const access = openHomeAccess({ home, env, ...(opts.logger ? { logger: opts.logger } : {}) });
    // With stored settings, an explicit `choose` (a test seam) still wins.
    const chooser = stored !== undefined && opts.choose === undefined ? stored.chooser(home) : undefined;
    const choose = chooser === undefined ? fixed : withFixedSecrets(chooser.choose);
    const resolver = createResolver({
      registry,
      choose,
      scopeFor: async (scopeId, adapter) => {
        const scope = await access.scopeFor(scopeId, adapter);
        made.set(scope, { home, runtime });
        return scope;
      },
      onSelect: (scopeId, capability, sessionId, adapterId) =>
        access.onSelect(scopeId, capability, sessionId, adapterId),
      onDisposeError: (adapterId, error) => opts.logger?.warn({ err: error, adapterId }, 'adapter dispose failed'),
    });
    const runtime: HomeRuntime = {
      access,
      resolver,
      choose,
      async close() {
        await resolver.dispose();
        await chooser?.close();
        await access.close();
      },
    };
    return runtime;
  };

  const core: AdapterCoreOptions = { registry, choose: fixed, open };
  const wizard: WizardServices = { registry, secretPresent: (home, key) => secretHeld(home, env, key) };
  return {
    registry,
    services: { ...createAdapterServices(core), wizard },
    open,
    doctor: (home) => homeAdapterFindings(core, home),
  };
}
