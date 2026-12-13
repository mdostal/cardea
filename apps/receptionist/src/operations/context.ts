import type { Secret } from '@cardea/conversation';
import type { HomePath } from '../home/resolve.js';
import type { AuditActor, ConfirmedVia } from '../log/audit.js';
import type { OperationContext, OperationScope, OperationServices, OperationVia } from './types.js';

/** The context every handler gets: the resolved home, who acts, which surface the call came through and the core services. */
export function createOperationContext(opts: {
  home: HomePath;
  via: OperationVia;
  services: OperationServices;
  actor?: AuditActor;
  confirmedVia?: ConfirmedVia;
  secrets?: ReadonlyMap<string, Secret>;
  /** The caller token's scopes; leave out for the operator at the terminal, who holds every scope. */
  scopes?: readonly OperationScope[];
}): OperationContext {
  return Object.freeze({
    home: opts.home,
    actor: opts.actor ?? 'operator',
    via: opts.via,
    ...(opts.confirmedVia ? { confirmedVia: opts.confirmedVia } : {}),
    ...(opts.secrets && opts.secrets.size > 0 ? { secrets: opts.secrets } : {}),
    services: opts.services,
    ...(opts.scopes === undefined ? {} : { scopes: Object.freeze([...opts.scopes]) }),
  });
}
