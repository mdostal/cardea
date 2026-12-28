// The startup sequence of the two listeners (R0.7). Everything it needs from outside `http/` is
// injected by the composition root, so no file here imports a store.
import type { FastifyInstance, FastifyPluginAsync } from 'fastify';
import type { Logger } from 'pino';
import type { EventStreams } from '../control/events-stream/index.js';
import { assertSeparateListeners, type ListenConfig } from '../core/listen-config.js';
import { version } from '../core/version.js';
import { PUBLIC_LISTENER_ENABLED } from '../log/audit.js';
import type { BearerAuthOptions } from './auth.js';
import { createOperatorServer, type OperatorRouteMount, type OperatorUiMount } from './operator.js';
import { createPublicServer } from './public.js';
import type { StatusEntry } from './routes/status.js';

/** The `system_audit` row written when the service starts with the public listener on. */
export interface PublicListenerAuditRow {
  kind: typeof PUBLIC_LISTENER_ENABLED;
}

export interface StartListenersOptions {
  config: ListenConfig;
  /** The current operator token; read on every request. */
  readToken(): Promise<string>;
  /** Optional token-record resolver (`tokens.json` + `secrets.env`). */
  resolveBearer?: BearerAuthOptions['resolveBearer'];
  listReceptionists(): Promise<StatusEntry[]>;
  /** Writes a `system_audit` row; a rejection aborts startup. */
  audit(row: PublicListenerAuditRow): Promise<void>;
  log: Logger;
  /** The conversation event streams, served on the operator listener only. */
  events?: EventStreams;
  /** Adds routes to the public listener (src/public/mount.ts). Only the composition root passes one. */
  mount?(app: FastifyInstance): void;
  /** The operator UI, for the operator listener only (ui-auth-session). */
  ui?: OperatorUiMount;
  /** The operator address check route (D92), for the operator listener only. */
  addressCheck?: OperatorRouteMount;
  /** The certificate question of the web server on this machine (PANT-2886), for the operator listener only. */
  certificateGate?: OperatorRouteMount;
  /** Recording playback (s7-recording-playback), for the operator listener only. */
  recordings?: OperatorRouteMount;
  /** The live camera route (s20-camera-mirror), for the operator listener only. */
  liveMedia?: OperatorRouteMount;
  /** The character model route (PANT-3421), for the operator listener only. */
  characterModels?: OperatorRouteMount;
  control?: FastifyPluginAsync;
}

export interface Listeners {
  operator: FastifyInstance;
  /** Present only when the public listener is on. */
  public?: FastifyInstance;
}

/**
 * Starts the operator listener and, when it is configured, the public listener, as two separate
 * Fastify instances. Trust rule: the two never share a port, a token or a route; and turning the
 * public listener on leaves a `system_audit` row and a log line before either socket is opened, so
 * a public listener never runs unrecorded: if the audit write fails, nothing listens.
 */
export async function startListeners(opts: StartListenersOptions): Promise<Listeners> {
  const { config, log } = opts;
  assertSeparateListeners(config);

  if (config.public !== undefined) {
    log.warn({ host: config.public.host, port: config.public.port }, 'public listener enabled');
    await opts.audit({ kind: PUBLIC_LISTENER_ENABLED });
  }

  const operator = createOperatorServer({
    version,
    host: config.operator.host,
    port: config.operator.port,
    logger: log,
    api: {
      readToken: opts.readToken,
      ...(opts.resolveBearer === undefined ? {} : { resolveBearer: opts.resolveBearer }),
      listReceptionists: opts.listReceptionists,
    },
    ...(opts.control ? { control: opts.control } : {}),
    ...(opts.events === undefined ? {} : { events: { streams: opts.events } }),
    ...(opts.ui === undefined ? {} : { ui: opts.ui }),
    ...(opts.addressCheck === undefined ? {} : { addressCheck: opts.addressCheck }),
    ...(opts.certificateGate === undefined ? {} : { certificateGate: opts.certificateGate }),
    ...(opts.recordings === undefined ? {} : { recordings: opts.recordings }),
    ...(opts.liveMedia === undefined ? {} : { liveMedia: opts.liveMedia }),
    ...(opts.characterModels === undefined ? {} : { characterModels: opts.characterModels }),
  });
  if (config.public === undefined) {
    await operator.listen(config.operator);
    return { operator };
  }

  const open = createPublicServer(opts.mount === undefined ? {} : { mount: opts.mount });
  try {
    await operator.listen(config.operator);
    await open.listen(config.public);
  } catch (error) {
    await Promise.allSettled([operator.close(), open.close()]);
    throw error;
  }
  return { operator, public: open };
}
