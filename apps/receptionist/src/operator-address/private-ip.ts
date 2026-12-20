// Whether an IP address is private to the operator's own network: never routed on the internet. An
// own_url operator address must resolve only to such addresses (D92).
import { isIP } from 'node:net';

function ipv4Parts(address: string): number[] | undefined {
  const parts = address.split('.').map(Number);
  return parts.length === 4 && parts.every((part) => Number.isInteger(part) && part >= 0 && part <= 255)
    ? parts
    : undefined;
}

function privateIpv4(address: string): boolean {
  const parts = ipv4Parts(address);
  if (parts === undefined) return false;
  const [a = 0, b = 0] = parts;
  return (
    a === 10 || // the 10/8 private block
    a === 127 || // loopback
    (a === 172 && b >= 16 && b <= 31) || // the 172.16/12 private block
    (a === 192 && b === 168) || // the 192.168/16 private block
    (a === 169 && b === 254) || // link-local
    (a === 100 && b >= 64 && b <= 127) // the 100.64/10 block: carrier-grade NAT and tailnets
  );
}

function privateIpv6(address: string): boolean {
  const lower = address.toLowerCase();
  if (lower === '::1') return true;
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(lower);
  if (mapped?.[1] !== undefined) return privateIpv4(mapped[1]);
  const first = Number.parseInt(lower.split(':')[0] || '0', 16);
  return (
    (first & 0xfe00) === 0xfc00 || // fc00::/7, unique local (tailnets use fd7a:115c:a1e0::/48)
    (first & 0xffc0) === 0xfe80 // fe80::/10, link-local
  );
}

/** True when `address` is an IP address that is not reachable from the internet. */
export function isPrivateAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return privateIpv4(address);
  if (family === 6) return privateIpv6(address);
  return false;
}
