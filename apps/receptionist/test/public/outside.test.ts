// PANT-2886: from outside, only the phone company's routes and the fixed check answer exist. The web server in
// front (scripts/install-server) forwards to the public listener alone; this proves what that listener gives away,
// also to a caller who forges the Host or the forwarding headers a proxy would set.

import { request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import { startListeners } from '../../src/http/listeners.js';
import { PUBLIC_NOT_FOUND_BODY, PUBLIC_PING_BODY } from '../../src/http/public.js';
import { ALL_OPERATIONS } from '../../src/operations/index.js';
import { createMount } from '../../src/public/mount.js';
import { bearer, captureLogger, RECEPTIONISTS, TOKEN, track } from '../http/support.js';
import { FAKE_ADAPTER, memoryBindings } from './support.js';

const FORGED: Record<string, string>[] = [
  {},
  { host: '127.0.0.1:8752' },
  { host: 'localhost' },
  { host: 'calls.example.org', 'x-forwarded-for': '127.0.0.1', 'x-real-ip': '127.0.0.1' },
  { 'x-forwarded-host': '127.0.0.1:8752', 'x-forwarded-proto': 'http', 'x-forwarded-port': '8752' },
  { forwarded: 'for=127.0.0.1;host=127.0.0.1:8752;proto=http' },
  { 'x-original-url': '/api/v1/status', 'x-rewrite-url': '/api/v1/status', 'x-forwarded-prefix': '/api' },
  bearer(TOKEN),
];

const PATHS = [
  '/',
  '/api',
  '/api/v1/status',
  '/api/v1/events/stream',
  '/mcp',
  '/ui/',
  '/ui/index.html',
  '/health',
  '/_cardea/certificate?domain=calls.example.org',
  '/_cardea/operator-address/x',
  '/metrics',
  '/.env',
  '/hooks',
  '/hooks/',
  '/ws/',
  '/hooks/../api/v1/status',
  '/hooks/%2e%2e/api/v1/status',
  '//api/v1/status',
  '/_cardea/ping/../../api/v1/status',
];

function ask(port: number, method: string, path: string, headers: Record<string, string>) {
  // node:http sends the path and the Host exactly as written; fetch would clean them up first.
  return new Promise<{ status: number; body: string; names: string[] }>((resolve, reject) => {
    const sent = request({ host: '127.0.0.1', port, method, path, headers }, (answer) => {
      const chunks: Buffer[] = [];
      answer.on('data', (chunk) => chunks.push(chunk));
      answer.on('end', () =>
        resolve({
          status: answer.statusCode ?? 0,
          body: Buffer.concat(chunks).toString(),
          names: Object.keys(answer.headers),
        }),
      );
    });
    sent.on('error', reject);
    sent.end();
  });
}

describe('PANT-2886 what the outside reaches', () => {
  it('nothing but the fixed answer, whatever headers are forged', async () => {
    const listeners = await startListeners({
      config: { operator: { host: '127.0.0.1', port: 0 }, public: { host: '127.0.0.1', port: 0 } },
      readToken: async () => TOKEN,
      listReceptionists: async () => RECEPTIONISTS,
      audit: async () => {},
      log: captureLogger().log,
      mount: createMount({ adapters: [FAKE_ADAPTER], ...memoryBindings({}) }),
    });
    track(listeners.operator);
    track(listeners.public);
    if (listeners.public === undefined) throw new Error('the public listener did not start');
    const { port } = listeners.public.server.address() as AddressInfo;

    for (const headers of FORGED) {
      for (const path of PATHS) {
        for (const method of ['GET', 'POST']) {
          const answer = await ask(port, method, path, headers);
          expect(answer.status, `${method} ${path} ${JSON.stringify(headers)}`).toBe(404);
          expect(answer.body).toBe(PUBLIC_NOT_FOUND_BODY);
          expect(answer.names).not.toContain('server');
        }
      }
      expect(await ask(port, 'GET', '/_cardea/ping', headers)).toMatchObject({ status: 200, body: PUBLIC_PING_BODY });
    }
    for (const { name } of ALL_OPERATIONS) {
      expect((await ask(port, 'POST', `/api/v1/operations/${name}`, bearer(TOKEN))).status, name).toBe(404);
    }
  });
});
