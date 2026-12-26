// Reads the page a knowledge draft is written from (PANT-3284). The page is data: its text is returned
// and nothing in it is followed, except a redirect, whose address is checked like the first one.
import { isPublicHttps, type PublicAnswer, publicGet } from '../net/public-get.js';

export const PAGE_MAX_BYTES = 2 * 1024 * 1024;
export const PAGE_MAX_REDIRECTS = 3;
const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const READABLE = /^(text\/html|application\/xhtml\+xml|text\/plain|text\/markdown)\s*(;|$)/i;

export type PageFormat = 'html' | 'text';
export type FetchedPage = { ok: true; text: string; format: PageFormat } | { ok: false; reason: string };
export type FetchPage = (address: string) => Promise<FetchedPage>;
export type Get = (url: URL, headers: Record<string, string>, limit: number) => Promise<PublicAnswer>;

const NOT_PUBLIC =
  'Only a public https page can be read: no http, no address with a password or a port of its own, no IP address and no local name. Save the page and pass the file instead.';
const NOT_READ = `The page could not be read: it did not answer, is not public, or is larger than ${PAGE_MAX_BYTES / 1024 / 1024} MB. Save the page and pass the file instead.`;

const refuse = (reason: string): FetchedPage => ({ ok: false, reason });

export function parsed(address: string, base?: URL): URL | undefined {
  try {
    const url = new URL(address, base);
    return isPublicHttps(url) && url.port === '' ? url : undefined;
  } catch {
    return undefined;
  }
}

export function decoded(body: Buffer, contentType: string): string {
  const charset = /charset=["']?([\w-]{1,40})/i.exec(contentType)?.[1] ?? 'utf-8';
  try {
    return new TextDecoder(charset).decode(body);
  } catch {
    return body.toString('utf8');
  }
}

/** Reads one public page. Every refusal is fixed text: what the server said is never in it. */
export async function fetchPage(address: string, get: Get = publicGet): Promise<FetchedPage> {
  let url = parsed(address);
  for (let hops = 0; hops <= PAGE_MAX_REDIRECTS; hops += 1) {
    if (url === undefined) return refuse(NOT_PUBLIC);
    const headers = { 'User-Agent': 'Mozilla/5.0 (compatible; knowledge-draft)', Accept: 'text/html, text/plain' };
    const answer = await get(url, headers, PAGE_MAX_BYTES).catch(() => undefined);
    if (answer === undefined) return refuse(NOT_READ);
    if (REDIRECTS.has(answer.status) && answer.location !== undefined) {
      url = parsed(answer.location, url);
      continue;
    }
    if (answer.status !== 200) return refuse(NOT_READ);
    const type = answer.contentType ?? '';
    if (!READABLE.test(type)) return refuse('That address is not a web page or a text file.');
    return { ok: true, text: decoded(answer.body, type), format: /html/i.test(type) ? 'html' : 'text' };
  }
  return refuse('The page redirects too many times. Pass the address it ends at.');
}

/** What is kept of an address: never its query or fragment, which may hold a token. */
export function pageName(address: string): string {
  const { origin, pathname } = new URL(address);
  return `${origin}${pathname}`.slice(0, 300);
}
