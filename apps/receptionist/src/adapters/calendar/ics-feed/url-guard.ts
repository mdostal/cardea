// URL validation for `calendar.ics-feed` (plan section 4.5, J3.22, J3.24, J3.25).
//
// Enforces https-only and refuses private/loopback hosts unless the operator explicitly confirmed
// them in the wizard (`allowPrivate: true`). Never puts the URL or any part of it in an error.
import { isIP } from 'node:net';
import { CalendarReadError } from '../../../contracts/calendar.js';

/** Returns true if `hostname` is a loopback, link-local, RFC1918 private or `.local` host. */
export function isPrivateOrLoopbackHost(hostname: string): boolean {
  const host = hostname
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '');
  if (host === '' || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) {
    return true;
  }
  const ipVersion = isIP(host);
  if (ipVersion === 4) {
    const parts = host.split('.').map((p) => Number.parseInt(p, 10));
    const [a = 0, b = 0] = parts;
    if (a === 127) return true; // 127.0.0.0/8 loopback
    if (a === 10) return true; // 10.0.0.0/8 private
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 private
    if (a === 192 && b === 168) return true; // 192.168.0.0/16 private
    if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local
    if (a === 0) return true; // 0.0.0.0/8
    return false;
  }
  if (ipVersion === 6) {
    if (host === '::1' || host === '::') return true;
    if (host.startsWith('fc') || host.startsWith('fd')) return true; // fc00::/7 ULA
    if (host.startsWith('fe8') || host.startsWith('fe9') || host.startsWith('fea') || host.startsWith('feb')) {
      return true; // fe80::/10 link-local
    }
    if (host.startsWith('::ffff:')) {
      return isPrivateOrLoopbackHost(host.slice('::ffff:'.length));
    }
    return false;
  }
  return false;
}

export interface FeedUrlValidationOptions {
  allowPrivate?: boolean;
}

/**
 * Validates and parses a feed URL. Throws `CalendarReadError` with a safe reason enum
 * (`insecure_url` or `private_address`) and never includes the URL in the error message.
 */
export function parseFeedUrl(raw: string, opts: FeedUrlValidationOptions = {}): URL {
  let parsed: URL;
  try {
    parsed = new URL(raw.trim());
  } catch {
    throw new CalendarReadError('insecure_url');
  }
  if (parsed.protocol !== 'https:') {
    throw new CalendarReadError('insecure_url');
  }
  if (!parsed.hostname) {
    throw new CalendarReadError('insecure_url');
  }
  if (!opts.allowPrivate && isPrivateOrLoopbackHost(parsed.hostname)) {
    throw new CalendarReadError('private_address');
  }
  return parsed;
}
