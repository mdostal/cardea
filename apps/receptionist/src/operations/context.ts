import type { HomePath } from '../home/resolve.js';
import type { AuditActor } from '../log/audit.js';
import type { OperationContext, OperationServices, OperationVia } from './types.js';

/** The context every handler gets: the resolved home, who acts, which surface the call came through and the core services. */
export function createOperationContext(opts: {
  home: HomePath;
  via: OperationVia;
  services: OperationServices;
  actor?: AuditActor;
}): OperationContext {
  return Object.freeze({
    home: opts.home,
    actor: opts.actor ?? 'operator',
    via: opts.via,
    services: opts.services,
  });
}
