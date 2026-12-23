// The pieces of the phone path e2e (S12.13, S12.14) that stand in for a phone's network: a CA made for this run
// alone, an https proxy with its certificate in front of the operator listener (the operator's own reverse
// proxy), a name for it that resolves to this machine inside this process only, and a real terminal for
// `cardea ui pair` through Python's `pty`. Nothing is added to a system trust store: this process trusts the CA
// through Node's default CA list until `restore()`, Chromium through its SPKI hash on the command line.
import { execFileSync, spawn } from 'node:child_process';
import { createHash, X509Certificate } from 'node:crypto';
import dnsPromises from 'node:dns/promises';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { createServer, type Server } from 'node:https';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import tls from 'node:tls';

/** The operator's private name for this machine; `.example` is reserved, so it can name nothing real. */
export const PHONE_HOST = 'cardea.home.example';

export interface RunCa {
  caPem: string;
  /** The base64 SHA-256 of the CA's SubjectPublicKeyInfo, as `--ignore-certificate-errors-spki-list` takes it. */
  spki: string;
  leafKey: string;
  /** The leaf for `PHONE_HOST` followed by the CA. */
  chain: string;
}

/** A CA and a leaf for `PHONE_HOST` signed by it, made with the openssl CLI in `dir`; both expire in two days. */
export function makeRunCa(dir: string): RunCa {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const at = (name: string) => join(dir, name);
  const openssl = (...args: string[]) => execFileSync('openssl', args, { stdio: ['ignore', 'ignore', 'pipe'] });
  const ec = ['-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes'];
  openssl(
    'req',
    '-x509',
    ...ec,
    '-keyout',
    at('ca.key'),
    '-out',
    at('ca.pem'),
    '-days',
    '2',
    '-subj',
    '/CN=Cardea verify run CA',
    '-addext',
    'basicConstraints=critical,CA:TRUE',
    '-addext',
    'keyUsage=critical,keyCertSign,cRLSign',
  );
  openssl('req', ...ec, '-keyout', at('leaf.key'), '-out', at('leaf.csr'), '-subj', `/CN=${PHONE_HOST}`);
  writeFileSync(
    at('leaf.ext'),
    `subjectAltName=DNS:${PHONE_HOST}\nbasicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=serverAuth\n`,
  );
  openssl(
    'x509',
    '-req',
    '-in',
    at('leaf.csr'),
    '-CA',
    at('ca.pem'),
    '-CAkey',
    at('ca.key'),
    '-set_serial',
    `0x${Date.now().toString(16)}`,
    '-days',
    '2',
    '-extfile',
    at('leaf.ext'),
    '-out',
    at('leaf.pem'),
  );
  const caPem = readFileSync(at('ca.pem'), 'utf8');
  const spkiDer = new X509Certificate(caPem).publicKey.export({ type: 'spki', format: 'der' });
  return {
    caPem,
    spki: createHash('sha256').update(spkiDer).digest('base64'),
    leafKey: readFileSync(at('leaf.key'), 'utf8'),
    chain: readFileSync(at('leaf.pem'), 'utf8') + caPem,
  };
}

/**
 * In this process only: `PHONE_HOST` resolves to 127.0.0.1 through `node:dns/promises` (what the operator
 * address check resolves with), and Node's default CA list holds the run's CA. Returns the undo.
 */
export function trustInProcess(ca: RunCa): () => void {
  const realLookup = dnsPromises.lookup;
  const lookup = ((host: string, options?: unknown) =>
    host === PHONE_HOST
      ? Promise.resolve(
          (options as { all?: boolean } | undefined)?.all
            ? [{ address: '127.0.0.1', family: 4 }]
            : { address: '127.0.0.1', family: 4 },
        )
      : // biome-ignore lint/suspicious/noExplicitAny: passes the caller's own overload through.
        (realLookup as any)(host, options)) as typeof dnsPromises.lookup;
  dnsPromises.lookup = lookup;
  syncBuiltinESMExports();
  const defaults = tls.getCACertificates('default');
  tls.setDefaultCACertificates([...defaults, ca.caPem]);
  return () => {
    dnsPromises.lookup = realLookup;
    syncBuiltinESMExports();
    tls.setDefaultCACertificates(defaults);
  };
}

export interface HttpsProxy {
  port: number;
  close(): Promise<void>;
}

/**
 * The operator's reverse proxy: terminates https with the run's leaf on 127.0.0.1 and forwards each request,
 * with its original Host header, to the operator listener on `target`. Responses stream (the live view's events).
 */
export async function httpsProxy(ca: RunCa, port: number, target: number): Promise<HttpsProxy> {
  const server: Server = createServer({ key: ca.leafKey, cert: ca.chain }, (req, res) => {
    const upstream = httpRequest(
      { host: '127.0.0.1', port: target, method: req.method, path: req.url, headers: req.headers },
      (answer) => {
        res.writeHead(answer.statusCode ?? 502, answer.headers);
        answer.pipe(res);
      },
    );
    upstream.on('error', () => res.destroy());
    res.on('close', () => upstream.destroy());
    req.pipe(upstream);
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen({ host: '127.0.0.1', port }, resolve);
  });
  return {
    port,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

/** Runs `argv` at a real terminal (Python's `pty`, isolated with `-I`), and gives what the terminal showed. */
export function atTerminal(argv: string[], env: NodeJS.ProcessEnv, timeoutMs = 60_000): Promise<string> {
  const script = 'import os,pty,sys\nsys.exit(os.waitstatus_to_exitcode(pty.spawn(sys.argv[1:])))';
  return new Promise((resolve, reject) => {
    const child = spawn('python3', ['-I', '-c', script, ...argv], { env, stdio: ['pipe', 'pipe', 'pipe'] });
    const out: Buffer[] = [];
    child.stdout.on('data', (chunk: Buffer) => out.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => out.push(chunk));
    child.stdin.end();
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    child.on('error', reject);
    child.on('close', (code) => {
      clearTimeout(timer);
      const shown = Buffer.concat(out).toString('utf8');
      if (code === 0) resolve(shown);
      else reject(new Error(`${argv.slice(1).join(' ')} at a terminal exited ${code}: ${shown}`));
    });
  });
}
