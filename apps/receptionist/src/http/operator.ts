import Fastify, { type FastifyBaseLogger, type FastifyInstance } from 'fastify';
import type { Logger } from 'pino';
import { registerHealthRoute } from './routes/health.js';

export interface OperatorServerOptions {
  version: string;
  host: string;
  port: number;
  logger: Logger;
}

/** Builds the operator listener; the caller listens on `host` and `port`. */
export function createOperatorServer(opts: OperatorServerOptions): FastifyInstance {
  // Widened so the instance carries Fastify's default logger type and matches the FastifyInstance return type.
  const loggerInstance: FastifyBaseLogger = opts.logger;
  const server = Fastify({ loggerInstance });
  registerHealthRoute(server, opts.version);
  return server;
}
