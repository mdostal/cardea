// Meeting links in an invitation (j3-invite-parser, plan section 4.8). Pure code:
// nothing here fetches, resolves or follows an address. A link is recognised
// only when its scheme is https, it has no user part and no unusual port, its
// host is a platform's domain or ends with a dot and that domain, and its path
// has the shape the platform uses for a meeting. Everything else is not a link.
//
// The host rules are data, one line per platform. They were checked against the
// platforms' own documentation when this file was written; the evidence is in
// the pull request of j3-invite-parser and the list is in docs/meetings.md.

/** The platforms of the meeting-join contract (plan section 4.1); this file adds no name. */
export type InvitePlatform = 'zoom' | 'google_meet' | 'teams' | 'webex' | 'unknown';

/** A platform's host rule and the path shapes of its meeting links. */
interface PlatformRule {
  platform: Exclude<InvitePlatform, 'unknown'>;
  /** Accepted when the host equals one of these or ends with a dot and one of these. */
  domains: readonly string[];
  /** Accepted paths; every pattern is anchored and has no nested quantifier. */
  paths: readonly RegExp[];
}

/** One line per platform. Order is the order a platform is tried; hosts never overlap. */
export const PLATFORM_RULES: readonly PlatformRule[] = Object.freeze([
  {
    platform: 'zoom',
    domains: ['zoom.us', 'zoomgov.com'],
    paths: [/^\/[jws]\/\d{9,11}\/?$/, /^\/my\/[a-z0-9._-]{1,64}\/?$/i],
  },
  { platform: 'google_meet', domains: ['meet.google.com'], paths: [/^\/[a-z]{3}-[a-z]{4}-[a-z]{3}\/?$/] },
  {
    platform: 'teams',
    domains: ['teams.microsoft.com', 'teams.live.com'],
    paths: [/^\/l\/meetup-join\/[A-Za-z0-9%._@:-]{1,512}\/[A-Za-z0-9%._-]{1,64}\/?$/, /^\/meet\/\d{6,20}\/?$/],
  },
  {
    platform: 'webex',
    domains: ['webex.com'],
    paths: [/^\/meet\/[a-z0-9._-]{1,64}\/?$/i, /^\/join\/[a-z0-9._-]{1,64}\/?$/i, /^\/[a-z0-9-]{1,64}\/j\.php$/i],
  },
]);

/**
 * Mail-protection wrappers that carry the real address readably in one query
 * parameter. A wrapped link is unwrapped once; what comes out goes through the
 * same rules and is never unwrapped again.
 */
export const WRAPPER_RULES: readonly { name: string; domains: readonly string[]; param: string }[] = Object.freeze([
  { name: 'microsoft-safe-links', domains: ['safelinks.protection.outlook.com'], param: 'url' },
]);

/** The longest candidate address looked at, in characters. */
export const MAX_LINK_CHARS = 2048;

/** A recognised meeting link. */
export interface RecognisedLink {
  platform: Exclude<InvitePlatform, 'unknown'>;
  link: string;
}

/** True when `host` is `domain` or ends with a dot and `domain`. */
export function hostMatches(host: string, domain: string): boolean {
  return host === domain || (host.length > domain.length && host.endsWith(`.${domain}`));
}

/** Parses an https address with no user part and the default port, or returns undefined. */
function strictHttps(text: string): URL | undefined {
  if (text.length > MAX_LINK_CHARS) return undefined;
  if (!URL.canParse(text)) return undefined;
  const url = new URL(text);
  if (url.protocol !== 'https:') return undefined;
  if (url.username !== '' || url.password !== '') return undefined;
  if (url.port !== '') return undefined;
  const host = url.hostname;
  if (host === '' || host.endsWith('.') || host.startsWith('[')) return undefined;
  return url;
}

/** The platform rule whose host and path accept `url`, if any. */
function matchPlatform(url: URL): RecognisedLink | undefined {
  for (const rule of PLATFORM_RULES) {
    if (!rule.domains.some((domain) => hostMatches(url.hostname, domain))) continue;
    if (!rule.paths.some((path) => path.test(url.pathname))) return undefined;
    const normalised = new URL(url.href);
    normalised.hash = '';
    return { platform: rule.platform, link: normalised.href };
  }
  return undefined;
}

/** The wrapped address when `url` is a known mail-protection wrapper, else undefined. */
function unwrap(url: URL): string | undefined {
  for (const wrapper of WRAPPER_RULES) {
    if (!wrapper.domains.some((domain) => hostMatches(url.hostname, domain))) continue;
    const inner = url.searchParams.get(wrapper.param);
    return inner ?? undefined;
  }
  return undefined;
}

/** True when `url` is a known wrapper, whatever it wraps. */
function isWrapper(url: URL): boolean {
  return WRAPPER_RULES.some((wrapper) => wrapper.domains.some((domain) => hostMatches(url.hostname, domain)));
}

/**
 * Recognises one candidate address. Returns the platform and the normalised
 * link (fragment removed, host lower-cased by the URL parser) or undefined.
 */
export function recogniseLink(candidate: string): RecognisedLink | undefined {
  const url = strictHttps(candidate);
  if (!url) return undefined;
  if (isWrapper(url)) {
    const inner = unwrap(url);
    if (inner === undefined) return undefined;
    const innerUrl = strictHttps(inner);
    if (!innerUrl || isWrapper(innerUrl)) return undefined;
    return matchPlatform(innerUrl);
  }
  return matchPlatform(url);
}

// A run of characters that can belong to an address; one quantifier, linear.
const TOKEN = /[^\s<>"'`()[\]{}|\\^]+/g;
// Punctuation a sentence puts after an address.
const TRAILING = new Set(['.', ',', ';', ':', '!', '?']);

/** The candidate addresses in `text`, in text order (anything containing `://`). */
export function candidateLinks(text: string): string[] {
  const out: string[] = [];
  for (const match of text.matchAll(TOKEN)) {
    let token = match[0];
    const at = token.indexOf('://');
    if (at < 0) continue;
    // Start at the scheme: "Join:https://..." keeps "https://...".
    let start = at;
    while (start > 0 && isSchemeChar(token.charCodeAt(start - 1))) start -= 1;
    token = token.slice(start);
    let end = token.length;
    while (end > 0 && TRAILING.has(token.charAt(end - 1))) end -= 1;
    token = token.slice(0, end);
    if (token.length > 0 && token.length <= MAX_LINK_CHARS) out.push(token);
  }
  return out;
}

function isSchemeChar(code: number): boolean {
  return (code >= 0x61 && code <= 0x7a) || (code >= 0x41 && code <= 0x5a);
}

/** Every recognised link in `text`, in text order. */
export function findLinks(text: string): RecognisedLink[] {
  const out: RecognisedLink[] = [];
  for (const candidate of candidateLinks(text)) {
    const link = recogniseLink(candidate);
    if (link) out.push(link);
  }
  return out;
}
