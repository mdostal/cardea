// What a company's home page shows of its look (PANT-3520): its name, logo, main colour and its pages on social
// sites. Offered to a person apart from the facts and applied nowhere by itself. Read from the page's own marks with
// fixed rules; a value that is not of the expected form is left out.
import { attribute, decodeEntities, plainLine, tagEnd } from './page-lines.js';

export const LOOK_FIELDS = ['name', 'logo', 'colour', 'link'] as const;
export type LookField = (typeof LOOK_FIELDS)[number];
export interface FoundLook {
  field: LookField;
  value: string;
  /** The logo as a data address. */
  image?: string;
}

/** The largest logo that is kept. */
export const LOGO_MAX_BYTES = 200 * 1024;
const LINKS_MAX = 6;
const SOCIAL =
  /^(?:www\.|[a-z]{2}\.)?(linkedin\.com|facebook\.com|instagram\.com|youtube\.com|x\.com|twitter\.com|tiktok\.com|github\.com|bsky\.app)$/;
/** A button that shares the page is no page of the company. */
const SHARES = /\/(share|sharer|intent|dialog|plugins)\b/i;

function* tags(html: string, name: string): Generator<string> {
  const opening = new RegExp(`<${name}\\s`, 'gi');
  for (let found = opening.exec(html); found !== null; found = opening.exec(html)) {
    const end = tagEnd(html, found.index);
    yield html.slice(found.index, Math.min(end, found.index + 4000));
    opening.lastIndex = Math.max(end, found.index + 1);
  }
}

const absolute = (address: string | undefined, base: URL): URL | undefined => {
  try {
    return address === undefined ? undefined : new URL(decodeEntities(address.trim()), base);
  } catch {
    return undefined;
  }
};

/** The look the home page at `base` shows, and where its logo is. */
export function lookOf(html: string, base: URL): { looks: FoundLook[]; logo: URL | undefined } {
  const looks: FoundLook[] = [];
  let name: string | undefined;
  let logo: URL | undefined;
  for (const tag of tags(html, 'meta')) {
    const content = decodeEntities(attribute(tag, 'content') ?? '').trim();
    if (attribute(tag, 'property')?.toLowerCase() === 'og:site_name') name ??= content;
    if (attribute(tag, 'name')?.toLowerCase() === 'theme-color' && /^#([\da-f]{3}|[\da-f]{6})$/i.test(content)) {
      if (!looks.some(({ field }) => field === 'colour')) looks.push({ field: 'colour', value: content.toLowerCase() });
    }
  }
  const title = /<title[^>]*>([^<]{1,300})/i.exec(html)?.[1];
  name ??= title === undefined ? undefined : decodeEntities(title).split(/\s[|–—·-]\s/)[0];
  const called = plainLine(name ?? '');
  if (called !== '' && called.length <= 80) looks.unshift({ field: 'name', value: called });

  for (const tag of tags(html, 'img')) {
    const said = ['alt', 'src', 'class', 'id'].map((one) => attribute(tag, one) ?? '').join(' ');
    if (/logo/i.test(said)) logo ??= absolute(attribute(tag, 'src'), base);
  }
  for (const tag of tags(html, 'link')) {
    if (/apple-touch-icon/i.test(attribute(tag, 'rel') ?? '')) logo ??= absolute(attribute(tag, 'href'), base);
  }
  const links = new Set<string>();
  for (const tag of tags(html, 'a')) {
    const url = absolute(attribute(tag, 'href'), base);
    if (url?.protocol !== 'https:' || url.pathname === '/' || SHARES.test(url.pathname)) continue;
    if (SOCIAL.test(url.hostname) && links.size < LINKS_MAX) {
      links.add(`https://${url.hostname}${url.pathname.replace(/\/+$/, '')}`.slice(0, 200));
    }
  }
  return { looks: [...looks, ...[...links].map((value) => ({ field: 'link' as const, value }))], logo };
}

/** The image as a data address when its bytes are a PNG, JPEG or WebP; what the server calls it is not believed. */
export function logoImage(bytes: Buffer): string | undefined {
  if (bytes.length > LOGO_MAX_BYTES) return undefined;
  const starts = (hex: string, at = 0) => bytes.subarray(at, at + hex.length / 2).toString('hex') === hex;
  const type = starts('89504e470d0a1a0a')
    ? 'png'
    : starts('ffd8ff')
      ? 'jpeg'
      : starts('52494646') && starts('57454250', 8)
        ? 'webp'
        : undefined;
  return type === undefined ? undefined : `data:image/${type};base64,${bytes.toString('base64')}`;
}
