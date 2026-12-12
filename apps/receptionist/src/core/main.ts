import type { FastifyInstance } from 'fastify';
import { createOperatorServer } from '../http/operator.js';
import { createLogger, type Logger } from '../log/logger.js';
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
