// A fake Flayr link API at the HTTPS boundary (s20-flayr-link), shared by the link tests of the terminal and the
// browser. No network is contacted: `https.request` is replaced, so the real address check and body limit run.
import { EventEmitter } from 'node:events';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import https from 'node:https';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { vi } from 'vitest';

export const LINK_KEY = 'example-linked-read-key-0123456789';
export const USER_CODE = 'ABCD-EFGH';

export type Answer = { status: number; json: unknown };
interface Seen {
  method: string;
  host: string;
  path: string;
  headers: Record<string, string>;
  body: Record<string, unknown> | undefined;
}

/**
 * A fake Flayr link API on `https.request`: the device answer, then one token answer per poll, in order. A
 * `deviceStatus` other than 200 answers the device request with that status, as a Flayr without the link does.
 */
export function fakeFlayrLink(
  tokens: Answer[],
  device: Partial<Record<string, unknown>> = {},
  revoke = 204,
  deviceStatus = 200,
) {
  const seen: Seen[] = [];
  let poll = 0;
  const answer = (method: string, path: string, host: string): Answer => {
    if (method === 'POST' && path === '/api/v2/link/device' && deviceStatus !== 200)
      return { status: deviceStatus, json: { error: 'No API route' } };
    if (method === 'POST' && path === '/api/v2/link/device')
      return {
        status: 200,
        json: {
          device_code: 'example-device-code',
          user_code: USER_CODE,
          verification_uri: `https://${host}/link`,
          verification_uri_complete: `https://${host}/link?code=${USER_CODE}`,
          expires_in: 600,
          interval: 5,
          ...device,
        },
      };
    if (method === 'POST' && path === '/api/v2/link/token') {
      const next = tokens[Math.min(poll, tokens.length - 1)] as Answer;
      poll += 1;
      return next;
    }
    if (method === 'DELETE' && path === '/api/v2/link/key') return { status: revoke, json: {} };
    return { status: 404, json: { error: 'not_found' } };
  };
  vi.spyOn(https, 'request').mockImplementation(((
    url: URL,
    opts: https.RequestOptions,
    callback: (res: Readable) => void,
  ) => {
    const req = Object.assign(new EventEmitter(), {
      end(payload?: Buffer) {
        const method = opts.method ?? 'GET';
        const text = payload?.toString('utf8');
        seen.push({
          method,
          host: url.hostname,
          path: url.pathname + url.search,
          headers: opts.headers as Record<string, string>,
          body: text === undefined ? undefined : (JSON.parse(text) as Record<string, unknown>),
        });
        const reply = answer(method, url.pathname, url.hostname);
        const res = Object.assign(Readable.from([Buffer.from(JSON.stringify(reply.json))]), {
          statusCode: reply.status,
          headers: {},
          complete: true,
        });
        queueMicrotask(() => callback(res));
      },
    });
    return req;
  }) as unknown as typeof https.request);
  return { seen, polls: () => seen.filter((s) => s.path === '/api/v2/link/token') };
}

export const pending: Answer = { status: 400, json: { error: 'authorization_pending' } };
export const granted: Answer = {
  status: 200,
  json: { access_token: LINK_KEY, token_type: 'Bearer', scope: 'characters:read characters:export', key_id: 'k1' },
};

/** Every file under `root` whose bytes contain `needle`, relative to `root`. */
export function filesHolding(root: string, needle: string, rel = ''): string[] {
  return readdirSync(join(root, rel)).flatMap((name) => {
    const path = join(rel, name);
    if (statSync(join(root, path)).isDirectory()) return filesHolding(root, needle, path);
    return readFileSync(join(root, path)).includes(needle) ? [path] : [];
  });
}
