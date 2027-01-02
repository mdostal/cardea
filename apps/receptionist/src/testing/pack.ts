// The test provider pack (PANT-2778): lets the built `cardea` binary run against loopback fakes, so a
// test can spawn `cardea start` the way an operator runs it and place a scripted call through it.
//
// One switch turns it on: CARDEA_TEST_PACK=<path to a pack file>. It is refused, before anything is
// read or written, unless the home comes from CARDEA_HOME (no --home flag) and that directory holds
// the marker file `cardea-test-home`. An operator's home never has the marker, so the switch can never
// point a real install at fakes. Without the switch this module does nothing.
//
// What the pack swaps (docs/testing/test-pack.md):
//   carrier    every Twilio REST request goes to a loopback fake carrier instead of api.twilio.com
//   publicUrl  the public address is this fixed one; no Tailscale client is looked for or started
//   hosts      fetch to a named host (model, speech, Cal.com, Calendly, Google) goes to a loopback base,
//              and so does a provider WebSocket to it (wss becomes ws; `socketUrl` in socket-url.ts)
// Every other connection to a non-loopback host is refused, so a test cannot reach the network.

import { lstatSync, readFileSync, statSync } from 'node:fs';
import net from 'node:net';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { ADAPTERS } from '../adapters/index.js';
import { isLoopback } from '../adapters/llm/loopback.js';
import type { TwilioHttpClient } from '../adapters/numbers/twilio/client.js';
import { numbersTwilioDescriptor } from '../adapters/numbers/twilio/descriptor.js';
import type { CliSeams } from '../cli/services.js';
import { phoneStartHook } from '../phone/start-hook.js';
import type { TunnelHandle, TunnelProvider } from '../tunnel/port.js';
import { setSocketRewrite } from './socket-url.js';

/** The one test-only switch: the path of a pack file. */
export const TEST_PACK_ENV = 'CARDEA_TEST_PACK';
/** The file that marks a home as a test home; the pack is refused anywhere else. */
export const TEST_HOME_MARKER = 'cardea-test-home';

const loopbackUrl = z
  .string()
  .trim()
  .refine((value) => {
    try {
      const url = new URL(value);
      return url.protocol === 'http:' && isLoopback(url.hostname) && url.username === '' && url.password === '';
    } catch {
      return false;
    }
  }, 'must be an http address on this machine (localhost, 127.0.0.1 or ::1) with no user name or password');

const hostName = z
  .string()
  .regex(/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/, 'must be a lower-case host name');

export const testPackSchema = z.strictObject({
  v: z.literal(1),
  /** Run the scripted LiveKit worker on a test pair of loopback ports. */
  voicePort: z.number().int().min(1024).max(65533).optional(),
  /** Base address of the fake carrier; Twilio REST requests are posted to `<carrier>/twilio`. */
  carrier: loopbackUrl.optional(),
  /** The public address the fixed tunnel hands out (https, no trailing slash). */
  publicUrl: z
    .string()
    .trim()
    .refine((value) => {
      try {
        const url = new URL(value);
        return url.protocol === 'https:' && url.origin === value;
      } catch {
        return false;
      }
    }, 'must be an https origin with no path or trailing slash')
    .optional(),
  /** Provider host to loopback base, e.g. "api.openai.com": "http://127.0.0.1:4100". */
  hosts: z.record(hostName, loopbackUrl).optional(),
});

export type TestPack = z.infer<typeof testPackSchema>;

/** Why `home` is not a test home, or `undefined` when it is. */
export function testHomeProblem(home: string | undefined): string | undefined {
  if (home === undefined || home === '') return `${TEST_PACK_ENV} needs CARDEA_HOME set to a test home`;
  const dir = resolve(home);
  if (!statSync(dir, { throwIfNoEntry: false })?.isDirectory())
    return `${TEST_PACK_ENV}: the home ${dir} does not exist`;
  if (!lstatSync(join(dir, TEST_HOME_MARKER), { throwIfNoEntry: false })?.isFile()) {
    return `${TEST_PACK_ENV} is refused: ${dir} is not a test home (it has no ${TEST_HOME_MARKER} file)`;
  }
  return undefined;
}

/** Reads and checks a pack file; throws with a message naming the first problem. */
export function readTestPack(path: string): TestPack {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    throw new Error(`${TEST_PACK_ENV}: cannot read the pack file ${path}: ${(error as Error).message}`);
  }
  const parsed = testPackSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where = issue?.path.length ? issue.path.join('.') : 'pack';
    throw new Error(`${TEST_PACK_ENV}: ${where} ${issue?.message ?? 'is invalid'}`);
  }
  return parsed.data;
}

/** A Twilio HTTP client that posts each SDK request, as JSON, to the fake carrier. Headers are not sent. */
export function loopbackTwilioClient(carrier: string): TwilioHttpClient {
  const endpoint = `${carrier.replace(/\/+$/, '')}/twilio`;
  return {
    async request(req) {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ method: req.method, uri: req.uri, params: req.params ?? {}, data: req.data ?? {} }),
      });
      const answer = (await res.json()) as { statusCode: number; body: unknown };
      return { statusCode: answer.statusCode, body: answer.body, headers: {} };
    },
  };
}

/** A tunnel that is always up at `publicUrl`. */
export function fixedTunnel(publicUrl: string): TunnelProvider {
  return {
    id: 'tailscale',
    async start(): Promise<TunnelHandle> {
      return { publicUrl, onUrlChange: () => {}, stop: async () => {} };
    },
  };
}

/** Where `url` goes under the pack: its loopback replacement, itself when on loopback, or `undefined` (refused). */
export function rewriteUrl(url: URL, hosts: Readonly<Record<string, string>>): URL | undefined {
  const base = hosts[url.hostname.toLowerCase()];
  if (base !== undefined) {
    const target = new URL(base);
    const prefix = target.pathname.replace(/\/+$/, '');
    return new URL(`${target.origin}${prefix}${url.pathname}${url.search}`);
  }
  if ((url.protocol === 'http:' || url.protocol === 'https:') && isLoopback(url.hostname)) return url;
  if (url.protocol === 'data:' || url.protocol === 'blob:') return url;
  return undefined;
}

/** Where a provider socket at `url` goes under the pack: ws to the mapped loopback base, itself on loopback, or refused. */
export function rewriteSocketUrl(url: URL, hosts: Readonly<Record<string, string>>): URL | undefined {
  if (url.protocol !== 'ws:' && url.protocol !== 'wss:') return undefined;
  const mapped = hosts[url.hostname.toLowerCase()] !== undefined;
  if (!mapped && !isLoopback(url.hostname)) return undefined;
  const target = rewriteUrl(new URL(url.href.replace(/^ws/, 'http')), hosts);
  if (target === undefined) return undefined;
  target.protocol = mapped || url.protocol === 'ws:' ? 'ws:' : 'wss:';
  return target;
}

/** A fetch that rewrites mapped hosts and refuses any other host off this machine. */
export function packFetch(inner: typeof fetch, hosts: Readonly<Record<string, string>>): typeof fetch {
  return (input, init) => {
    const original = input instanceof Request ? input.url : String(input);
    const target = rewriteUrl(new URL(original), hosts);
    if (target === undefined) {
      return Promise.reject(new TypeError(`${TEST_PACK_ENV}: refused a request to ${new URL(original).host}`));
    }
    if (input instanceof Request) return inner(new Request(target, input), init);
    return inner(target, init);
  };
}

function connectHost(args: unknown[]): string | undefined {
  // net.connect and tls.connect pass an already normalized [options, callback] tuple.
  const [first, second] = Array.isArray(args[0]) ? args[0] : args;
  if (typeof first === 'object' && first !== null) {
    const opts = first as { host?: string; path?: string };
    if (typeof opts.path === 'string') return undefined; // a local socket file
    return opts.host ?? 'localhost';
  }
  if (typeof first === 'string' && !/^\d+$/.test(first)) return undefined; // a local socket file
  return typeof second === 'string' ? second : 'localhost';
}

let socketGuarded = false;

/** Refuses every socket to a host off this machine, for the life of the process. */
export function guardSockets(): void {
  if (socketGuarded) return;
  socketGuarded = true;
  const connect = net.Socket.prototype.connect as (...args: unknown[]) => net.Socket;
  net.Socket.prototype.connect = function guardedConnect(this: net.Socket, ...args: unknown[]) {
    const host = connectHost(args);
    if (host !== undefined && !isLoopback(host)) {
      const error = new Error(`${TEST_PACK_ENV}: refused a connection to ${host}`);
      process.nextTick(() => this.destroy(error));
      return this;
    }
    return connect.apply(this, args);
  } as typeof net.Socket.prototype.connect;
}

/** The seams the pack gives the CLI. */
export function packSeams(pack: TestPack): CliSeams {
  const seams: CliSeams = {};
  if (pack.voicePort !== undefined) {
    seams.voice = {
      basePort: pack.voicePort,
      workerScript: fileURLToPath(new URL('../../test/support/pack-voice.mjs', import.meta.url)),
    };
  }
  if (pack.carrier !== undefined) {
    const httpClient = loopbackTwilioClient(pack.carrier);
    seams.adapters = Object.freeze(
      ADAPTERS.map((d) => (d.id === 'numbers.twilio' ? numbersTwilioDescriptor({ httpClient }) : d)),
    );
  }
  if (pack.publicUrl !== undefined) {
    const tunnel = fixedTunnel(pack.publicUrl);
    seams.hooks = Object.freeze([phoneStartHook({ tailscale: async () => tunnel })]);
  }
  return seams;
}

export type TestPackLoad = { ok: true; seams: CliSeams; on: boolean } | { ok: false; message: string };

/**
 * Loads the pack when the switch is set: checks the home, reads the pack, installs the fetch rewrite and
 * the socket guard, and returns the CLI seams. Without the switch: `{ ok: true, on: false, seams: {} }`.
 */
export function loadTestPack(env: NodeJS.ProcessEnv, argv: readonly string[]): TestPackLoad {
  const path = env[TEST_PACK_ENV];
  if (path === undefined || path === '') return { ok: true, on: false, seams: {} };
  if (argv.some((arg) => arg === '--home' || arg.startsWith('--home='))) {
    return { ok: false, message: `${TEST_PACK_ENV} is refused with --home; set CARDEA_HOME to a test home instead` };
  }
  const problem = testHomeProblem(env.CARDEA_HOME);
  if (problem !== undefined) return { ok: false, message: problem };
  let pack: TestPack;
  try {
    pack = readTestPack(path);
  } catch (error) {
    return { ok: false, message: (error as Error).message };
  }
  globalThis.fetch = packFetch(globalThis.fetch.bind(globalThis), pack.hosts ?? {});
  setSocketRewrite((url) => rewriteSocketUrl(url, pack.hosts ?? {}));
  guardSockets();
  return { ok: true, on: true, seams: packSeams(pack) };
}
