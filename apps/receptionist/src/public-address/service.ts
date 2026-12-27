// The public https address of an install on a server (PANT-2886, D45): the setup page asks for it, says which DNS
// record to make, checks the record and the address, and takes it into use only once it answers. It carries the
// phone company's calls to the public listener and nothing else; the operator's own page is never behind it.
//
// Two steps, because the certificate can only be made once the DNS record points here:
//   set    a person approves the name. It is written down as wanted, which lets the web server in front ask for its
//          certificate (public-address/tls-gate.ts); calls keep arriving where they did.
//   check  looks up the record, asks the address over https for the fixed body of the public listener and, when it
//          answers, makes it the install's public address and points the phone numbers at it.
import { Resolver } from 'node:dns/promises';
import { isIP } from 'node:net';
import type { HomePath } from '../home/resolve.js';
import type { AuditSurface } from '../log/audit.js';
import { checkReachable, type Fetcher } from '../tunnel/check.js';
import { validateOwnUrl } from '../tunnel/own-url.js';
import type { ServerFacts } from './server.js';

export const WANTED_KEY = 'public_address.wanted';
const PROVIDER_KEY = 'tunnel.provider';
const URL_KEY = 'public_base_url';
/** A first visit waits for the certificate to be made. */
const FIRST_ANSWER_MS = 30_000;
const DNS_MS = 4_000;

export type PublicAddressState =
  /** Nothing chosen yet. */
  | 'none'
  /** A Cloudflare quick tunnel, whose address changes at each start. */
  | 'quick_tunnel'
  /** The name has no DNS record yet. */
  | 'dns_missing'
  /** The name points at another machine. */
  | 'dns_wrong'
  /** The record is right (or cannot be compared) and nothing answers over https. */
  | 'no_answer'
  /** Something else answers at the address. */
  | 'wrong_service'
  | 'answers';

export interface DnsRecord {
  type: 'A' | 'AAAA';
  name: string;
  value: string;
}

export interface PublicAddressView {
  /** The address calls use now. */
  url: string | null;
  /** The approved address that is not in use yet. */
  wanted: string | null;
  state: PublicAddressState;
  /** The records to make for the address, when this is a server that knows its own addresses. */
  records: DnsRecord[];
  /** What the name points at now. */
  found: string[];
  /** True on a server whose web server makes the certificate by itself. */
  certificates: boolean;
  lines: string[];
}

export interface PublicAddressStore {
  read(home: HomePath): Promise<Record<string, string>>;
  write(home: HomePath, entries: readonly (readonly [string, string])[], via: AuditSurface): Promise<void>;
}

export interface PublicAddressDeps {
  store: PublicAddressStore;
  server(): ServerFacts | undefined;
  /** Points the phone numbers at the address, all or only those not connected; how many took it. */
  repoint(home: HomePath, which: 'all' | 'unconnected'): Promise<{ connected: number; refused: number }>;
  resolve?(host: string): Promise<string[]>;
  fetcher?: Fetcher;
  timeoutMs?: number;
}

export class PublicAddressError extends Error {
  override name = 'PublicAddressError';
}

/** The addresses `host` has in DNS, asked of the name servers and never of this machine's hosts file. */
export async function dnsAddresses(host: string): Promise<string[]> {
  const resolver = new Resolver({ timeout: DNS_MS, tries: 1 });
  const [four, six] = await Promise.allSettled([resolver.resolve4(host), resolver.resolve6(host)]);
  return [...(four.status === 'fulfilled' ? four.value : []), ...(six.status === 'fulfilled' ? six.value : [])];
}

/** The https origin of a name or address as a person types it. */
export function originOf(typed: string): string {
  const text = typed.trim();
  let origin: string;
  try {
    origin = validateOwnUrl(/^[a-z]+:\/\//i.test(text) ? text : `https://${text}`);
  } catch (error) {
    throw new PublicAddressError((error as Error).message);
  }
  const url = new URL(origin);
  const name = url.hostname.replace(/^\[|\]$/g, '');
  if (isIP(name) !== 0 || !name.includes('.')) {
    throw new PublicAddressError('Type a name you own, like calls.example.org. A bare IP address gets no certificate.');
  }
  return origin;
}

/** On a server set up by scripts/install-server the address is a plain name: the web server serves port 443 only. */
function plainName(origin: string): void {
  const url = new URL(origin);
  if (url.port !== '' || url.pathname !== '/') {
    throw new PublicAddressError('Type only the name, like calls.example.org, with no port and no path.');
  }
}

function counted({ connected, refused }: { connected: number; refused: number }): string[] {
  const lines: string[] = [];
  if (connected > 0) lines.push(`${connected} phone number${connected === 1 ? ' was' : 's were'} pointed at it.`);
  if (refused > 0) {
    lines.push(`${refused} phone number${refused === 1 ? ' was' : 's were'} not: see Phone numbers for the reason.`);
  }
  return lines;
}

export function createPublicAddress(deps: PublicAddressDeps) {
  const resolve = deps.resolve ?? dnsAddresses;
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

  async function look(home: HomePath, timeoutMs: number): Promise<PublicAddressView> {
    const stored = await deps.store.read(home);
    const server = deps.server();
    const provider = stored[PROVIDER_KEY];
    const wanted = stored[WANTED_KEY] || null;
    const url = stored[URL_KEY] || null;
    const base = { url, wanted, certificates: server !== undefined };
    const target = wanted ?? (provider === 'cloudflared' ? null : url);
    if (target === null) {
      return provider === 'cloudflared'
        ? {
            ...base,
            state: 'quick_tunnel',
            records: [],
            found: [],
            lines: ['Calls arrive over a free link that changes each time Cardea starts.'],
          }
        : { ...base, state: 'none', records: [], found: [], lines: ['No public address yet, so no call can arrive.'] };
    }
    const host = new URL(target).hostname;
    const records: DnsRecord[] = (server?.publicIps ?? []).map((value) => ({
      type: isIP(value) === 6 ? 'AAAA' : 'A',
      name: host,
      value,
    }));
    const found = await resolve(host).catch(() => []);
    const view = { ...base, records, found };
    if (found.length === 0) {
      return {
        ...view,
        state: 'dns_missing',
        lines: [`${host} has no DNS record yet. A new one can take a few minutes.`],
      };
    }
    const strangers = records.length === 0 ? [] : found.filter((ip) => !records.some((one) => same(one.value, ip)));
    if (strangers.length > 0) {
      return {
        ...view,
        state: 'dns_wrong',
        lines: [`${host} points at ${strangers.join(', ')}, which is not this server. Change or remove that record.`],
      };
    }
    const answer = await checkReachable(target, deps.fetcher, timeoutMs);
    if (answer.outcome === 'reachable') {
      return { ...view, state: 'answers', lines: [`${target} answers over https.`] };
    }
    return answer.outcome === 'wrong_service'
      ? { ...view, state: 'wrong_service', lines: [`Something else answers at ${target} (HTTP ${answer.status}).`] }
      : {
          ...view,
          state: 'no_answer',
          lines: [
            `${target} does not answer over https yet (${answer.reason}).`,
            server === undefined
              ? 'Check that it forwards to this machine and has a certificate.'
              : 'The certificate takes up to a minute. If it stays like this, check that ports 80 and 443 are open in your provider’s own firewall.',
          ],
        };
  }

  /** Takes the wanted address into use when it answers. */
  async function check(home: HomePath, via: AuditSurface): Promise<PublicAddressView> {
    const view = await look(home, deps.timeoutMs ?? FIRST_ANSWER_MS);
    if (view.state !== 'answers') return view;
    // A number waits when its key was pasted after the start; looking again connects it.
    if (view.wanted === null)
      return { ...view, lines: [...view.lines, ...counted(await deps.repoint(home, 'unconnected'))] };
    await deps.store.write(
      home,
      [
        [URL_KEY, view.wanted],
        [PROVIDER_KEY, 'own_url'],
        [WANTED_KEY, ''],
      ],
      via,
    );
    const lines = [...view.lines, 'Calls use this address from now on.', ...counted(await deps.repoint(home, 'all'))];
    return { ...view, url: view.wanted, wanted: null, lines };
  }

  return {
    show: (home: HomePath) => look(home, 5_000),
    check,
    async set(home: HomePath, typed: string, via: AuditSurface): Promise<PublicAddressView> {
      const origin = originOf(typed);
      if (deps.server() !== undefined) plainName(origin);
      const stored = await deps.store.read(home);
      if (stored[URL_KEY] !== origin || stored[PROVIDER_KEY] !== 'own_url') {
        await deps.store.write(home, [[WANTED_KEY, origin]], via);
      } else if (stored[WANTED_KEY]) {
        await deps.store.write(home, [[WANTED_KEY, '']], via);
      }
      return check(home, via);
    },
  };
}

export type PublicAddressService = ReturnType<typeof createPublicAddress>;
