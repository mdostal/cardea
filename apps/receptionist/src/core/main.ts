import { type AdapterDescriptor, createRegistry, createResolver, type Registry } from '@cardea/conversation';
import type { FastifyInstance } from 'fastify';
import { ADAPTERS } from '../adapters/index.js';
import { CAPABILITY_IDS } from '../capabilities.js';
import { createOperatorServer } from '../http/operator.js';
import { createLogger, type Logger } from '../log/logger.js';
import type { AdapterServices } from '../operations/types.js';
import type { HomePath } from '../store/slug.js';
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
import type { AdapterFinding } from './doctor.js';
import { version } from './version.js';

export const DEFAULT_HOST = '127.0.0.1';
export const DEFAULT_PORT = 8752;

type Env = Record<string, string | undefined>;

/** Reads `CARDEA_HOST` (default loopback) and `CARDEA_PORT` (default 8752). */
export function operatorConfig(env: Env): { host: string; port: number } {
  const host = env.CARDEA_HOST || DEFAULT_HOST;
  const raw = env.CARDEA_PORT;
  if (raw === undefined || raw === '') return { host, port: DEFAULT_PORT };
  const port = Number(raw);
  if (!/^\d+$/.test(raw) || port > 65535) {
    throw new Error(`CARDEA_PORT must be a whole number from 0 to 65535; got ${JSON.stringify(raw)}.`);
  }
  return { host, port };
}

/** The composition root: builds the logger and the operator server, then listens. */
export async function startOperatorService(opts: { env?: Env; logger?: Logger } = {}): Promise<FastifyInstance> {
  const { host, port } = operatorConfig(opts.env ?? process.env);
  const logger = opts.logger ?? createLogger();
  const server = createOperatorServer({ version, host, port, logger });
  await server.listen({ host, port });
  return server;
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
