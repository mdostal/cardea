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
  /** Set when an approval runs: the surface it was asked for on. */
  requestedVia?: OperationVia;
  /** The approval that runs, when one does. */
  approvalId?: string;
  client?: string;
  tokenId?: string;
  secrets?: ReadonlyMap<string, Secret>;
  /** The caller token's scopes; leave out for the operator at the terminal, who holds every scope. */
  scopes?: readonly OperationScope[];
}): OperationContext {
  return Object.freeze({
    home: opts.home,
    actor: opts.actor ?? 'operator',
    via: opts.via,
    ...(opts.confirmedVia ? { confirmedVia: opts.confirmedVia } : {}),
    ...(opts.requestedVia ? { requestedVia: opts.requestedVia } : {}),
    ...(opts.approvalId ? { approvalId: opts.approvalId } : {}),
    ...(opts.client ? { client: opts.client } : {}),
    ...(opts.tokenId ? { tokenId: opts.tokenId } : {}),
    ...(opts.secrets && opts.secrets.size > 0 ? { secrets: opts.secrets } : {}),
    services: opts.services,
    ...(opts.scopes === undefined ? {} : { scopes: Object.freeze([...opts.scopes]) }),
  });
}

/**
 * True when a person reads the answer in the browser: the call came through the operator API, or an approval runs
 * that was asked for there (PANT-3649). Such answers name the page and button, never a command.
 */
export function readOnPage(ctx: Pick<OperationContext, 'via' | 'requestedVia'>): boolean {
  return ctx.via === 'api' || ctx.requestedVia === 'api';
}
