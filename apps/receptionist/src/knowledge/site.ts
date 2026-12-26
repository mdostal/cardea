import { Parser } from 'htmlparser2';
import robotsParser from 'robots-parser';
import { publicGet } from '../net/public-get.js';
import { proposeEntries, TO_AN_ASSISTANT } from './draft.js';
import { decoded, type Get, PAGE_MAX_BYTES, PAGE_MAX_REDIRECTS, pageName, parsed } from './page.js';
import { pageLines, plainLine } from './page-lines.js';

const agent = 'knowledge-draft';
const priorities = [/^\/$/, /service|product/, /pric|rate/, /faq|question/, /contact/, /hours/, /about/];
function rank(address: string) {
  const path = new URL(address).pathname.toLowerCase();
  const index = priorities.findIndex((pattern) => pattern.test(path));
  return index < 0 ? priorities.length : index;
}

export function extract(text: string, html: boolean, source: string, base?: URL) {
  const links = new Set<string>();
  const branding = new Map<string, string>();
  function offer(field: string, value?: string) {
    if (value && !branding.has(field) && !TO_AN_ASSISTANT.test(value))
      branding.set(field, plainLine(value).slice(0, 300));
  }
  if (html) {
    let title = false;
    const parser = new Parser({
      onopentag(tag, a) {
        title = tag === 'title';
        if (tag === 'meta' && a.property === 'og:site_name') offer('Name', a.content);
        if (tag === 'meta' && a.name === 'theme-color' && /^#[\da-f]{6}$/i.test(a.content ?? ''))
          offer('Colour', a.content);
        const address = a.href ?? a.src;
        if (!base || !address) return;
        const url = parsed(address, base);
        if (!url) return;
        if ((tag === 'link' && a.rel?.includes('icon')) || (tag === 'img' && /logo/i.test(a.alt ?? a.src ?? '')))
          offer('Logo', pageName(url.href));
        if (tag !== 'a') return;
        if (url.origin === base.origin && links.size < 500) links.add(pageName(url.href));
        else if (/(^|\.)(linkedin|facebook|instagram|youtube|twitter|x)\.com$/i.test(url.hostname))
          offer(url.hostname, pageName(url.href));
      },
      ontext(value) {
        if (title) offer('Title', value);
      },
      onclosetag() {
        title = false;
      },
    });
    parser.end(text);
    if (!branding.has('Name')) offer('Name', branding.get('Title'));
    branding.delete('Title');
    for (const match of text.matchAll(/#[a-f\d]{6}\b/gi)) {
      if (branding.get('Colour') === match[0]) continue;
      if (branding.has('Colour')) {
        offer('Accent', match[0]);
        break;
      }
      offer('Colour', match[0]);
    }
  }
  const { entries } = proposeEntries(text, html ? 'html' : 'text');
  const facts = entries.map(({ title, body, topic }) => ({ title, body, topic }));
  // A short standalone note may have neither headings nor a long company description.
  if (!facts.length) {
    for (const line of pageLines(text, html ? 'html' : 'text')) {
      if (line.kind !== 'text' || TO_AN_ASSISTANT.test(line.text) || line.text.length > 600) continue;
      const topic = /[$£€]\s?\d/.test(line.text)
        ? 'price'
        : /\b(hours|open|weekdays)\b/i.test(line.text)
          ? 'hours'
          : 'company';
      facts.push({
        title: topic === 'price' ? 'Prices' : topic === 'hours' ? 'Hours' : 'Company',
        topic,
        body: line.text,
      });
      if (facts.length >= 20) break;
    }
  }
  return {
    source,
    links: [...links],
    brand: [...branding].map(([field, value]) => ({ field, value })),
    facts,
  };
}

export async function readSite(address: string, first: boolean, get: Get = publicGet) {
  const base = parsed(address);
  if (!base) throw Error('Use a public HTTPS address.');
  const headers = { 'User-Agent': agent, Accept: 'text/html, text/plain, application/xml' };
  const robotsUrl = new URL('/robots.txt', base);
  const rules = await get(robotsUrl, headers, PAGE_MAX_BYTES);
  if (![200, 404, 410].includes(rules.status)) throw Error('Could not verify robots.txt.');
  const robots = robotsParser(robotsUrl.href, rules.status === 200 ? rules.body.toString('utf8') : '');
  async function read(start: string) {
    let url = parsed(start, base);
    for (let hop = 0; hop <= PAGE_MAX_REDIRECTS; hop++) {
      if (!url || url.origin !== base?.origin || robots.isAllowed(url.href, agent) !== true) break;
      const response = await get(url, headers, PAGE_MAX_BYTES);
      if ([301, 302, 303, 307, 308].includes(response.status) && response.location) {
        url = parsed(response.location, url);
        continue;
      }
      if (response.status !== 200) break;
      const type = response.contentType ?? '';
      return { url, type, text: decoded(response.body, type) };
    }
    throw Error('Page unavailable');
  }
  const page = await read(base.href);
  if (!/^(text\/(html|plain|markdown)|application\/xhtml\+xml)\s*(;|$)/i.test(page.type)) throw Error('Not a page');
  const result = extract(page.text, /html/i.test(page.type), pageName(page.url.href), page.url);
  const links = new Set(result.links);
  if (first) {
    links.add(new URL('/', base).href);
    const sitemap = await read(robots.getSitemaps()[0] ?? '/sitemap.xml').catch(() => undefined);
    if (sitemap) {
      for (const match of sitemap.text.matchAll(/<loc>\s*([^<]{1,2000})<\/loc>/gi)) {
        const url = parsed(match[1]?.trim() ?? '', base);
        if (url?.origin === base.origin) links.add(pageName(url.href));
        if (links.size >= 2500) break;
      }
    }
  }
  return {
    ...result,
    links: [...links]
      .filter((url) => url !== result.source && robots.isAllowed(url, agent))
      .sort((a, b) => rank(a) - rank(b))
      .slice(0, 60),
  };
}
