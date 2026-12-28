// Whether a separate Cardea of this computer answers (PANT-3702, D140): the company menu shows one that does not as
// "not running" instead of a link that goes nowhere. Trust rules:
// - the probe goes only to a listed loopback address (`http://127.0.0.1:<port>/`, home/installs-list.ts), and to its
//   one path `/`; anything else is not asked at all;
// - it follows no redirect: any answer, a redirect included, means something answers there;
// - it carries no token, no cookie and no header of the request that asked: a bare GET with the Host header only;
// - it waits at most a second.
import { request } from 'node:http';
import { LOCAL_ADDRESS } from './installs-list.js';

/** A Cardea that has not answered by then counts as not running. */
export const PROBE_TIMEOUT_MS = 1000;

/** Whether something answers at the listed local `address` within `timeoutMs`. */
export function answers(address: string, timeoutMs: number = PROBE_TIMEOUT_MS): Promise<boolean> {
  const port = Number(LOCAL_ADDRESS.exec(address)?.[1]);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return Promise.resolve(false);
  return new Promise<boolean>((resolve) => {
    let done = false;
    const finish = (running: boolean) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      req.destroy();
      resolve(running);
    };
    const req = request({ host: '127.0.0.1', port, path: '/', method: 'GET', agent: false, headers: {} }, (res) => {
      res.resume();
      finish(true);
    });
    req.on('error', () => finish(false));
    const timer = setTimeout(() => finish(false), timeoutMs);
    req.end();
  });
}
