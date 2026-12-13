// Request guards of the operator listener (ui-auth-session, UI.33). The operator UI is served by the
// listener itself, so its requests are same-origin: a request whose `Origin` equals the listener's own
// validated origin is accepted, and every other origin is refused.
//
// The Host header is validated first, so a page on another name that resolves to this machine (DNS
// rebinding) cannot pass as the listener's own origin. Accepted names: the loopback names, the
// address the listener is bound to, the local address the request arrived on (for a listener bound
// to every address, so a phone on the network can reach it by IP), and the names listed in
// `CARDEA_UI_HOSTS` (a comma-separated list, for an https address or private tunnel in front of the
// operator listener).
import { isIP } from 'node:net';
import type { FastifyRequest } from 'fastify';
import type { AnyOperation, OperationRegistry, OperationScope, OperationVia } from '../operations/types.js';
import { EXCLUSIONS } from './exclusions.js';

const LOOPBACK_NAMES = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);
const WILDCARDS = new Set(['0.0.0.0', '::']);

/** `name` or `name:port`, with an IPv6 address in brackets. */
const HOST_HEADER = /^(\[[0-9a-fA-F:.]+\]|[A-Za-z0-9.-]+)(?::(\d{1,5}))?$/;

export interface OriginPolicy {
  /** The address the listener is bound to. */
  bindHost: string;
  /** Extra host names the operator allowed (`CARDEA_UI_HOSTS`). */
  allowedHosts?: readonly string[];
}

/** The host names `CARDEA_UI_HOSTS` and `CARDEA_ALLOWED_HOSTS` list, lower-cased; blanks dropped. */
export function allowedHostsFrom(env: Record<string, string | undefined>): string[] {
  return [env.CARDEA_UI_HOSTS ?? '', env.CARDEA_ALLOWED_HOSTS ?? '']
    .join(',')
    .split(',')
    .map((h) => h.trim().toLowerCase())
    .filter((h) => h !== '');
}

/**
 * Operations in `ops` that are enabled on `surface`, not excluded for `surface`, and whose
 * required scopes are all present in `grantedScopes`.
 */
export function operationsForScopes(
  ops: OperationRegistry,
  grantedScopes: ReadonlySet<OperationScope>,
  surface: OperationVia,
): AnyOperation[] {
  return ops.operations.filter(
    (op) =>
      op.surfaces[surface] &&
      !EXCLUSIONS.some((e) => e.name === op.name && !e[surface]) &&
      op.scopes.every((scope) => grantedScopes.has(scope)),
  );
}

function bracketed(address: string): string {
  return isIP(address) === 6 ? `[${address}]` : address;
}

/** The request's Host header when its name is one the listener answers to; otherwise undefined. */
export function validatedHost(request: FastifyRequest, policy: OriginPolicy): string | undefined {
  const header = request.headers.host;
  if (typeof header !== 'string') return undefined;
  const match = HOST_HEADER.exec(header);
  const name = match?.[1]?.toLowerCase();
  if (name === undefined) return undefined;
  const names = new Set(LOOPBACK_NAMES);
  if (!WILDCARDS.has(policy.bindHost)) names.add(bracketed(policy.bindHost).toLowerCase());
  const local = request.socket?.localAddress;
  if (WILDCARDS.has(policy.bindHost) && typeof local === 'string' && local !== '') {
    names.add(bracketed(local.replace(/^::ffff:/, '')).toLowerCase());
  }
  for (const h of policy.allowedHosts ?? []) names.add(h);
  return names.has(name) ? header.toLowerCase() : undefined;
}

/**
 * True when the request comes from a page of this listener: the Host is valid, the `Origin` header is
 * `http://<host>` or `https://<host>` for that same Host, and a `Sec-Fetch-Site` header, when the
 * browser sends one, says `same-origin`. A request with no Origin is refused: browsers send one on
 * every POST, and the route this guards is only for browsers.
 */
export function isSameOrigin(request: FastifyRequest, policy: OriginPolicy): boolean {
  const host = validatedHost(request, policy);
  if (host === undefined) return false;
  const origin = request.headers.origin;
  if (typeof origin !== 'string') return false;
  if (origin.toLowerCase() !== `http://${host}` && origin.toLowerCase() !== `https://${host}`) return false;
  const site = request.headers['sec-fetch-site'];
  return site === undefined || site === 'same-origin';
}
