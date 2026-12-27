// Where the two listeners bind (R0.7). The operator listener and the public listener never share a
// port, so traffic from outside cannot land on the operator API by a configuration slip.
//
// Environment (also in the README service section and `.env.example`):
//   CARDEA_HOST         operator listener address; default 127.0.0.1; may be 0.0.0.0 (in a container)
//   CARDEA_PORT         operator listener port; default 8752
//   CARDEA_PUBLIC_PORT  public listener port; unset by default. While unset the public listener is off,
//                       unless a receptionist's settings name a phone channel: it then binds 8753
//   CARDEA_PUBLIC_HOST  public listener address; default 127.0.0.1; never taken from CARDEA_HOST
//   CARDEA_PUBLIC_DEFAULT_PORT  the port the public listener takes when a phone channel turns it on and
//                       CARDEA_PUBLIC_PORT is unset; default 8753. A second home on the machine gets its
//                       own in its service file (PANT-3662)
import { isIP } from 'node:net';

export const DEFAULT_HOST = '127.0.0.1';
export const DEFAULT_PORT = 8752;
/** Where the public listener binds when a receptionist's settings turn it on and no variable names a port. */
export const DEFAULT_PUBLIC_PORT = 8753;

export interface ListenAddress {
  host: string;
  port: number;
}

export interface ListenConfig {
  operator: ListenAddress;
  /** Absent unless `CARDEA_PUBLIC_PORT` is set: the public listener is off by default. */
  public?: ListenAddress;
}

/** A listener setting that startup refuses; the message names the variable and the fix. */
export class ListenConfigError extends Error {
  override readonly name = 'ListenConfigError';
}

type Env = Record<string, string | undefined>;

const WILDCARDS = new Set(['0.0.0.0', '::']);
const HOSTNAME = /^[A-Za-z0-9]([A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$/;

function readPort(env: Env, variable: string): number | undefined {
  const raw = env[variable];
  if (raw === undefined || raw === '') return undefined;
  const port = Number(raw);
  if (!/^\d{1,5}$/.test(raw) || port < 1 || port > 65535) {
    throw new ListenConfigError(`${variable} must be a whole number from 1 to 65535; got ${JSON.stringify(raw)}.`);
  }
  return port;
}

function readHost(env: Env, variable: string): string {
  const raw = env[variable];
  if (raw === undefined || raw === '') return DEFAULT_HOST;
  if (isIP(raw) === 0 && !HOSTNAME.test(raw)) {
    throw new ListenConfigError(`${variable} must be an IP address or a host name; got ${JSON.stringify(raw)}.`);
  }
  return raw;
}

/**
 * Refuses a pair of listeners that would share a port. Trust rule: operator and public traffic never
 * meet on one socket. Equal ports are refused whatever the addresses; a wildcard address on one side
 * gets its own message because there one listener would silently lose the bind. Port 0 (an ephemeral
 * port, which the environment cannot ask for) never collides.
 */
export function assertSeparateListeners(config: ListenConfig): void {
  const { operator, public: open } = config;
  if (open === undefined || operator.port !== open.port || operator.port === 0) return;
  const wildcard = WILDCARDS.has(operator.host) !== WILDCARDS.has(open.host);
  throw new ListenConfigError(
    wildcard
      ? `The operator listener (${operator.host}) and the public listener (${open.host}) are both set to port ${open.port}, and one of them listens on every address. Give CARDEA_PUBLIC_PORT a different port from CARDEA_PORT.`
      : `The operator listener and the public listener are both set to port ${open.port}. Give CARDEA_PUBLIC_PORT a different port from CARDEA_PORT.`,
  );
}

/**
 * Resolves both listeners from the environment and validates them. Trust rule: the public listener
 * is off unless `CARDEA_PUBLIC_PORT` is set, binds loopback unless `CARDEA_PUBLIC_HOST` says
 * otherwise (it never inherits `CARDEA_HOST`), and can never share the operator listener's port.
 * Throws `ListenConfigError`, naming the variable, on any invalid value.
 */
export function resolveListenConfig(env: Env): ListenConfig {
  const operator: ListenAddress = {
    host: readHost(env, 'CARDEA_HOST'),
    port: readPort(env, 'CARDEA_PORT') ?? DEFAULT_PORT,
  };
  const publicPort = readPort(env, 'CARDEA_PUBLIC_PORT');
  // Validated even while the public listener is off, so a bad value is caught before it is turned on.
  const publicHost = readHost(env, 'CARDEA_PUBLIC_HOST');
  const config: ListenConfig =
    publicPort === undefined ? { operator } : { operator, public: { host: publicHost, port: publicPort } };
  assertSeparateListeners(config);
  return config;
}

/** The port the public listener takes when a phone channel turns it on: `CARDEA_PUBLIC_DEFAULT_PORT` or 8753. */
export function defaultPublicPort(env: Env): number {
  return readPort(env, 'CARDEA_PUBLIC_DEFAULT_PORT') ?? DEFAULT_PUBLIC_PORT;
}

/**
 * The same listeners with the public one on its default port, for a home whose receptionists use an
 * adapter that declares routes and whose environment names no public port. It binds loopback unless
 * `CARDEA_PUBLIC_HOST` says otherwise, like a public listener the environment turned on.
 */
export function withDefaultPublicListener(config: ListenConfig, env: Env): ListenConfig {
  if (config.public !== undefined) return config;
  const next: ListenConfig = {
    operator: config.operator,
    public: { host: readHost(env, 'CARDEA_PUBLIC_HOST'), port: defaultPublicPort(env) },
  };
  assertSeparateListeners(next);
  return next;
}
