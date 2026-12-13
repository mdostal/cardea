// What the operator listener adds for the operator UI (ui-auth-session): the shell, the pairing
// exchange, the interim operations route and the `ui` token resolver. Built by the composition root
// (core/main.ts) and handed to createOperatorServer, so `http/` imports nothing from here.
import type { FastifyInstance } from 'fastify';
import type { HomePath } from '../../home/resolve.js';
import { createUiSessionReader } from '../../home/token.js';
import { callerOf } from '../../http/auth.js';
import type { OpenRoute, OperatorUiMount } from '../../http/operator.js';
import type { OperationRegistry, OperationServices, UiAuditKind } from '../../operations/types.js';
import { allowedHostsFrom } from '../guards.js';
import { registerOperationsRoute } from './operations-route.js';
import { registerSessionRoute, SESSION_ROUTE } from './session-route.js';
import { registerUiShell, UI_SHELL_ROUTES } from './static.js';

/** The UI's routes that take no bearer token, each with the reason. */
export const UI_OPEN_ROUTES: readonly OpenRoute[] = [
  ...UI_SHELL_ROUTES.map((url) => ({
    url,
    reason: 'the operator UI shell: built static files only, and the browser holds no token before it signs in',
  })),
  {
    url: SESSION_ROUTE,
    reason:
      'the pairing exchange: a one-time code from `cardea ui pair` is the credential; same origin, JSON and rate limited',
  },
];

export interface OperatorUiOptions {
  home: HomePath;
  env: Record<string, string | undefined>;
  /** The address the operator listener binds. */
  bindHost: string;
  registry: OperationRegistry;
  services: OperationServices;
  audit(kind: UiAuditKind): Promise<void>;
  /** Test seams. */
  dist?: string;
  clock?: () => number;
}

export function createOperatorUi(opts: OperatorUiOptions): OperatorUiMount {
  const readSession = createUiSessionReader(
    opts.home,
    opts.clock === undefined ? undefined : () => new Date(opts.clock?.() ?? Date.now()),
  );
  return {
    openRoutes: UI_OPEN_ROUTES,
    async resolveUiToken(presented) {
      const session = await readSession(presented);
      return session === undefined
        ? undefined
        : { id: session.id, scopes: session.scopes, receptionists: session.receptionists };
    },
    register(app: FastifyInstance) {
      registerUiShell(app, opts.dist === undefined ? {} : { dist: opts.dist });
      registerSessionRoute(app, {
        home: opts.home,
        policy: { bindHost: opts.bindHost, allowedHosts: allowedHostsFrom(opts.env) },
        audit: opts.audit,
        ...(opts.clock === undefined ? {} : { clock: opts.clock }),
      });
      registerOperationsRoute(app, {
        home: opts.home,
        registry: opts.registry,
        services: opts.services,
        callerOf: (request) => callerOf(request as Parameters<typeof callerOf>[0]),
      });
    },
  };
}
