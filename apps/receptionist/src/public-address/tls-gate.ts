// The question the web server in front of the public listener asks before it gets a certificate (PANT-2886): is
// this name ours? Without it anyone could point any name at the server and use up the certificate limits. Caddy
// asks `GET /_cardea/certificate?domain=<name>` on the operator listener, over loopback; the answer is 200 for the
// address a person approved or the one in use, and 404 for everything else. It says nothing more.
import type { FastifyInstance } from 'fastify';
import type { HomePath } from '../home/resolve.js';
import type { OperatorRouteMount } from '../http/operator.js';
import { WANTED_KEY } from './service.js';

export const CERTIFICATE_ROUTE = '/_cardea/certificate';

/** The host names a certificate may be asked for: the approved address and the one in use. */
export function certificateHosts(stored: Readonly<Record<string, string>>): string[] {
  const urls = [stored[WANTED_KEY], stored['tunnel.provider'] === 'own_url' ? stored.public_base_url : undefined];
  return urls.flatMap((url) => {
    if (!url) return [];
    try {
      return [new URL(url).hostname.toLowerCase()];
    } catch {
      return [];
    }
  });
}

export function certificateGate(
  home: HomePath,
  read: (home: HomePath) => Promise<Record<string, string>>,
): OperatorRouteMount {
  return {
    openRoutes: [
      {
        url: CERTIFICATE_ROUTE,
        reason: 'the certificate question of the web server on this machine: yes or no for one name, nothing else',
      },
    ],
    register(app: FastifyInstance) {
      app.get<{ Querystring: { domain?: unknown } }>(CERTIFICATE_ROUTE, async (request, reply) => {
        const { domain } = request.query;
        const known = typeof domain === 'string' && certificateHosts(await read(home)).includes(domain.toLowerCase());
        return known ? reply.code(200).send({ ok: true }) : reply.code(404).send({ error: 'not_found' });
      });
    },
  };
}
