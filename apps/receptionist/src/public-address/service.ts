// The public https address of an install on a server (PANT-2886, D45): the setup page asks for it, says which DNS
// record to make, checks the record and the address, and takes it into use only once it answers. It carries the
// phone company's calls to the public listener and nothing else; the operator's own page is never behind it.
//
// Two steps, because the certificate can only be made once the DNS record points here:
//   set    a person approves the name. It is written down as wanted, which lets the web server in front ask for its
//          certificate (public-address/tls-gate.ts); calls keep arriving where they did.
//   check  looks up the record, asks the address over https for the fixed body of the public listener and, when it
//          answers, makes it the install's public address and points the phone numbers at it.
//
// Without a domain: `fixed` publishes the public listener at a free ts.net name that never changes (PANT-4118,
// tunnel/tailscale-funnel.ts). A person approves it once; Tailscale may then want to be opened at a link, and each
// `check` goes on from there until the name answers.
import { Resolver } from 'node:dns/promises';
import { isIP } from 'node:net';
import type { HomePath } from '../home/resolve.js';
import type { AuditSurface } from '../log/audit.js';
import { OperatorAddressError } from '../operator-address/port.js';
import { checkReachable, type Fetcher } from '../tunnel/check.js';
import { validateOwnUrl } from '../tunnel/own-url.js';
import { type LocalAddress, TunnelError, type TunnelProvider } from '../tunnel/port.js';
import type { ServerFacts } from './server.js';

export const WANTED_KEY = 'public_address.wanted';
/** `1` once a person approved the fixed free address and until it is in use. */
export const FIXED_KEY = 'public_address.fixed';
const FIXED_PROVIDER = 'tailscale';
const PROVIDER_KEY = 'tunnel.provider';
const URL_KEY = 'public_base_url';
/** A first visit waits for the certificate to be made. */
const FIRST_ANSWER_MS = 30_000;
const DNS_MS = 4_000;

/** What a person reads when a quick tunnel runs and its name is not in DNS (seen on 29 December 2026). */
export const LINK_NAME_UNKNOWN =
  'The free link does not work: its name is not known on the internet, so no call can arrive. That is at Cloudflare; Cardea keeps trying a new link. Better: use the fixed free address. It needs no domain and stays the same.';

export type PublicAddressState =
  /** Nothing chosen yet. */
  | 'none'
  /** A Cloudflare quick tunnel, whose address changes at each start. */
  | 'quick_tunnel'
  /** The fixed free address waits for a person to open `link`. */
  | 'open_link'
  /** The fixed free address could not be set up; the lines say why. */
  | 'not_ready'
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
  /** Tailscale's own page to open, with `open_link`. */
  link?: string;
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
  /** The fixed free address, and the public listener it leads to; absent where neither can be used. */
  fixed?(home: HomePath): Promise<TunnelProvider>;
  listener?(home: HomePath): LocalAddress | undefined;
  fetcher?: Fetcher;
  timeoutMs?: number;
}

export class PublicAddressError extends Error {
  override name = 'PublicAddressError';
}

/** The two public resolvers that answer over https, by name. Each answers `{ Answer: [{ type, data }] }`. */
const PUBLIC_RESOLVERS = ['https://dns.google/resolve', 'https://cloudflare-dns.com/dns-query'];
const RECORD_A = 1;
const RECORD_AAAA = 28;

type DnsFetch = (
  url: string,
  init: { signal: AbortSignal; headers: Record<string, string> },
) => Promise<{ ok: boolean; json(): Promise<unknown> }>;

/**
 * The addresses the internet has for `host`, asked of a public resolver over https (DNS over HTTPS, JSON form).
 * The second resolver is asked only when the first gives no usable answer. The answer comes over a connection
 * whose certificate is checked, and it works on a network that lets no outside name server through.
 */
export async function publicDnsAddresses(host: string, fetcher: DnsFetch = fetch): Promise<string[]> {
  const ask = async (resolver: string, type: 'A' | 'AAAA'): Promise<string[]> => {
    const response = await fetcher(`${resolver}?name=${encodeURIComponent(host)}&type=${type}`, {
      signal: AbortSignal.timeout(DNS_MS),
      headers: { accept: 'application/dns-json' },
    });
    if (!response.ok) throw new Error('the resolver refused');
    const body = (await response.json()) as { Answer?: { type?: unknown; data?: unknown }[] } | null;
    const wanted = type === 'A' ? RECORD_A : RECORD_AAAA;
    return (Array.isArray(body?.Answer) ? body.Answer : [])
      .filter((one) => one.type === wanted && typeof one.data === 'string' && isIP(one.data) !== 0)
      .map((one) => one.data as string);
  };
  for (const resolver of PUBLIC_RESOLVERS) {
    const [four, six] = await Promise.allSettled([ask(resolver, 'A'), ask(resolver, 'AAAA')]);
    if (four.status === 'rejected' && six.status === 'rejected') continue;
    return [...(four.status === 'fulfilled' ? four.value : []), ...(six.status === 'fulfilled' ? six.value : [])];
  }
  return [];
}

/** The addresses `host` has in DNS, asked of name servers and never of this machine's hosts file. */
export async function dnsAddresses(host: string): Promise<string[]> {
  // Tailscale on this machine answers its own names itself; callers want the internet's answer.
  if (host.endsWith('.ts.net')) return publicDnsAddresses(host);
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
    const fixed = stored[FIXED_KEY] === '1';
    if (fixed && wanted === null) {
      const lines = ['The fixed free address is approved and not ready yet. Check again to go on.'];
      return { ...base, state: 'not_ready', records: [], found: [], lines };
    }
    const target = wanted ?? (provider === 'cloudflared' ? null : url);
    if (target === null) {
      const dead =
        provider === 'cloudflared' && url !== null && deps.listener?.(home) !== undefined
          ? await checkReachable(url, deps.fetcher, timeoutMs).then(
              (one) => one.outcome === 'unreachable' && one.unknownName,
            )
          : false;
      return provider === 'cloudflared'
        ? {
            ...base,
            state: 'quick_tunnel',
            records: [],
            found: [],
            lines: dead ? [LINK_NAME_UNKNOWN] : ['Calls arrive over a free link that changes each time Cardea starts.'],
          }
        : { ...base, state: 'none', records: [], found: [], lines: ['No public address yet, so no call can arrive.'] };
    }
    const host = new URL(target).hostname;
    // The name of a fixed free address is Tailscale's: no record to make, and it points at Tailscale's own servers.
    const theirs = fixed || (wanted === null && provider === FIXED_PROVIDER);
    const records: DnsRecord[] = (theirs ? [] : (server?.publicIps ?? [])).map((value) => ({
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
        lines: [
          theirs
            ? `${host} is published, and its name is not known on the internet yet. The first time takes up to ten minutes.`
            : `${host} has no DNS record yet. A new one can take a few minutes.`,
        ],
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
            theirs
              ? 'The first time takes a few minutes, while Tailscale makes the certificate.'
              : server === undefined
                ? 'Check that it forwards to this machine and has a certificate.'
                : 'The certificate takes up to a minute. If it stays like this, check that ports 80 and 443 are open in your provider’s own firewall.',
          ],
        };
  }

  /** Publishes the fixed free address and names it wanted; what is still missing, when something is. */
  async function publish(home: HomePath, via: AuditSurface): Promise<PublicAddressView | undefined> {
    const stored = await deps.store.read(home);
    if (stored[FIXED_KEY] !== '1') return undefined;
    const waiting = (state: PublicAddressState, line: string, link?: string): PublicAddressView => ({
      url: stored[URL_KEY] || null,
      wanted: stored[WANTED_KEY] || null,
      state,
      records: [],
      found: [],
      certificates: deps.server() !== undefined,
      ...(link === undefined ? {} : { link }),
      lines: [line],
    });
    const listener = deps.listener?.(home);
    if (deps.fixed === undefined || listener === undefined) {
      return waiting(
        'not_ready',
        'Cardea is not running, so there is nothing to publish yet. Start it, then check again.',
      );
    }
    try {
      const { publicUrl } = await (await deps.fixed(home)).start(listener);
      if (stored[WANTED_KEY] !== publicUrl) await deps.store.write(home, [[WANTED_KEY, publicUrl]], via);
      return undefined;
    } catch (error) {
      if (error instanceof TunnelError) {
        return waiting(error.link === undefined ? 'not_ready' : 'open_link', error.message, error.link);
      }
      if (error instanceof OperatorAddressError) return waiting('not_ready', error.page ?? error.message);
      throw error;
    }
  }

  /** Takes the wanted address into use when it answers. */
  async function check(home: HomePath, via: AuditSurface): Promise<PublicAddressView> {
    const missing = await publish(home, via);
    if (missing !== undefined) return missing;
    const view = await look(home, deps.timeoutMs ?? FIRST_ANSWER_MS);
    if (view.state !== 'answers') return view;
    // A number waits when its key was pasted after the start; looking again connects it.
    if (view.wanted === null)
      return { ...view, lines: [...view.lines, ...counted(await deps.repoint(home, 'unconnected'))] };
    await deps.store.write(
      home,
      [
        [URL_KEY, view.wanted],
        [PROVIDER_KEY, (await deps.store.read(home))[FIXED_KEY] === '1' ? FIXED_PROVIDER : 'own_url'],
        [WANTED_KEY, ''],
        [FIXED_KEY, ''],
      ],
      via,
    );
    const lines = [...view.lines, 'Calls use this address from now on.', ...counted(await deps.repoint(home, 'all'))];
    return { ...view, url: view.wanted, wanted: null, lines };
  }

  return {
    show: (home: HomePath) => look(home, 5_000),
    check,
    /** A free https address that stays the same, with no domain: approved here, in use once it answers. */
    async fixed(home: HomePath, via: AuditSurface): Promise<PublicAddressView> {
      const stored = await deps.store.read(home);
      const inUse = stored[PROVIDER_KEY] === FIXED_PROVIDER && stored[URL_KEY] && !stored[WANTED_KEY];
      if (!inUse) {
        await deps.store.write(
          home,
          [
            [FIXED_KEY, '1'],
            [WANTED_KEY, ''],
          ],
          via,
        );
      }
      return check(home, via);
    },
    async set(home: HomePath, typed: string, via: AuditSurface): Promise<PublicAddressView> {
      const origin = originOf(typed);
      if (deps.server() !== undefined) plainName(origin);
      const stored = await deps.store.read(home);
      if (stored[FIXED_KEY]) await deps.store.write(home, [[FIXED_KEY, '']], via);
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
