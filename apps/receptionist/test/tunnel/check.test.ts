import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CARDEA_PING_BODY, CARDEA_PING_PATH, checkReachable } from '../../src/tunnel/check.js';

// A stub public server on loopback: /good serves the ping, /wrong another service, /slow never answers, anything else is a 404.
let server: Server;
let base: string;

beforeAll(async () => {
  server = createServer((request, response) => {
    if (request.url === `/good${CARDEA_PING_PATH}`) response.end(CARDEA_PING_BODY);
    else if (request.url === `/wrong${CARDEA_PING_PATH}`) response.end('<html>parked domain</html>');
    else if (request.url !== `/slow${CARDEA_PING_PATH}`) {
      response.statusCode = 404;
      response.end('not found');
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

describe('S1.90 reachability check', () => {
  it('reachability outcomes', async () => {
    expect(await checkReachable(`${base}/good`)).toEqual({ outcome: 'reachable' });
    expect(await checkReachable(`${base}/good/`)).toEqual({ outcome: 'reachable' });
    expect(await checkReachable(`${base}/wrong`)).toEqual({ outcome: 'wrong_service', status: 200 });
    expect(await checkReachable(`${base}/missing`)).toEqual({ outcome: 'wrong_service', status: 404 });
    expect(await checkReachable(`${base}/slow`, fetch, 200)).toEqual({
      outcome: 'unreachable',
      reason: 'no answer within 200 ms',
    });
  });
});
