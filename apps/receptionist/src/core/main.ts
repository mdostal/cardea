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
import { createOperatorUi } from '../control/ui/mount.js';
import { createTokenReader, secretsPath } from '../home/token.js';
import { type Listeners, startListeners } from '../http/listeners.js';
import type { InstallAuditKind } from '../log/audit.js';
import { createLogger, type Logger } from '../log/logger.js';
import { operations } from '../operations/index.js';
import type { AdapterServices, OperationServices, ReceptionistStatus, UiAuditKind } from '../operations/types.js';
import type { HomePath } from '../store/slug.js';
import { openSystemStore } from '../store/system-store.js';
import {
  type AdapterCoreOptions,
  type ChooseAdapter,
  chooseAdapter,
  createAdapterServices,
  type HomeRuntime,
  homeAdapterFindings,
  openHomeAccess,
  withFixedSecrets,
} from './adapters.js';
import { type AdapterFinding, runDoctor } from './doctor.js';
import { coreServices, isInitialised, notInitialised } from './init.js';
import { type ListenConfig, resolveListenConfig } from './listen-config.js';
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
 * what `doctor` checks the listener settings against.
 */
export function instanceServices(env: NodeJS.ProcessEnv, logger?: Logger): OperationServices {
  const mechanism = createAdapterMechanism(logger ? { logger } : {});
  return {
    ...coreServices,
    receptionistStatus,
    rotateOperatorToken,
    ...mechanism.services,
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
 * The composition root of the service. It refuses a home that holds no instance, loads every
 * receptionist (one that cannot open is reported as blocked and the rest still start), then starts
 * the listeners. Trust rules: the operator listener binds loopback unless `CARDEA_HOST` says
 * otherwise; the public listener is off unless `CARDEA_PUBLIC_PORT` is set, and turning it on is
 * written to `system_audit` before any socket opens; the operator token reaches the listener only
 * through the token reader, which reads the secrets file on demand; the status route gets the
 * receptionists through a function that reads the registry on every request; and this is the only
 * place that hands `mount` to the public server. Nothing is mounted in this version.
 */
export async function startService(opts: StartServiceOptions): Promise<StartedService> {
  const { home } = opts;
  if (!isInitialised(home)) throw new Error(notInitialised(home));
  const config = opts.config ?? resolveListenConfig(opts.env ?? process.env);
  const logger = opts.logger ?? createLogger();

  const receptionists = await receptionistStatus(home);
  const services = instanceServices(opts.env ?? process.env, logger);
  let listeners: Listeners;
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
        env: opts.env ?? process.env,
        bindHost: config.operator.host,
        registry: operations,
        services,
        audit: (kind) => recordUiAudit(home, kind),
        ...(opts.uiDist === undefined ? {} : { dist: opts.uiDist }),
      }),
      // The public listener serves nothing in this version; a later epic mounts its routes here.
      mount: () => {},
    });
  } catch (error) {
    throw bindError(error);
  }

  return {
    operatorUrl: urlOf(listeners.operator),
    ...(listeners.public === undefined ? {} : { publicUrl: urlOf(listeners.public) }),
    receptionists,
    listeners,
    async close() {
      await Promise.all([listeners.operator.close(), listeners.public?.close()]);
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
  readonly services: AdapterServices;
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
  return { registry, services: createAdapterServices(core), open, doctor: (home) => homeAdapterFindings(core, home) };
}
